import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { decrypt, deriveKey, encrypt } from '@crossfadio/core/server/crypto.js';
import { getDb } from '@crossfadio/core/server/store/db.js';
import { deleteUser, getAllUsers, getUserById, upsertUser } from '@crossfadio/core/server/store/users.js';
import { ensureUserCorpus } from '@crossfadio/core/server/user-corpus/bootstrap.js';
import { NCM_QR_CODE, NCM_QR_HINT, type NcmQrCode, type NcmQrHint } from '@crossfadio/core/shared/schema.js';

const ACTIVE_NCM_ID_META_KEY = 'local.active_ncm_id';
const LOCAL_KEY_FILENAME = 'local-key.bin';

const QR_MESSAGE: Record<NcmQrCode, string> = {
  [NCM_QR_CODE.EXPIRED]: '二维码已过期，请刷新重试',
  [NCM_QR_CODE.WAITING]: '等待扫码',
  [NCM_QR_CODE.SCANNED]: '已扫码，请在网易云 App 确认登录',
  [NCM_QR_CODE.AUTHORIZED]: '登录成功'
};

export type LocalNcmAccountSummary = {
  ncmId: string;
  nickname: string | null;
  avatarUrl: string | null;
  active: boolean;
  lastSeenAt: string;
};

export type LocalNcmSessionSnapshot = {
  ok: true;
  hasCookie: boolean;
  activeNcmId: string | null;
  profile: Record<string, unknown> | null;
  accounts: LocalNcmAccountSummary[];
};

export type LocalQrStatusResult = {
  code: NcmQrCode;
  hint: NcmQrHint;
  message: string;
  hasCookie: boolean;
  ncmId?: string;
  profile?: Record<string, unknown> | null;
};

export function loadOrCreateLocalSecret(dataDir: string): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, LOCAL_KEY_FILENAME);
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (raw.length >= 32) return raw;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyPath, `${generated}\n`, { mode: 0o600 });
  return generated;
}

export class LocalNcmSessionManager {
  private readonly encryptionKey: Buffer;
  private readonly anonClient: NcmClient;
  private readonly onAccountChanged?: (activeNcmId: string | null) => void;

  constructor(options: {
    ncmBaseUrl: string;
    localSecret: string;
    onAccountChanged?: (activeNcmId: string | null) => void;
  }) {
    this.encryptionKey = deriveKey(options.localSecret);
    this.anonClient = new NcmClient(options.ncmBaseUrl, { getCookie: () => null });
    this.onAccountChanged = options.onAccountChanged;
  }

  getActiveNcmId(): string | null {
    const row = getDb()
      .prepare<[string], { value: string }>('SELECT value FROM meta WHERE key = ?')
      .get(ACTIVE_NCM_ID_META_KEY);
    if (row?.value) {
      const user = getUserById(row.value);
      if (user) return user.ncm_id;
    }
    const users = getAllUsers();
    if (users.length > 0) {
      this.setActiveNcmId(users[0].ncm_id, false);
      return users[0].ncm_id;
    }
    return null;
  }

  getActiveClient(): { userId: string; ncmClient: NcmClient } | null {
    const ncmId = this.getActiveNcmId();
    if (!ncmId) return null;
    const user = getUserById(ncmId);
    if (!user) return null;
    try {
      const cookie = decrypt(user.ncm_cookie, this.encryptionKey);
      return {
        userId: ncmId,
        ncmClient: this.anonClient.withCookie(cookie)
      };
    } catch {
      return null;
    }
  }

  getAnonClient(): NcmClient {
    return this.anonClient;
  }

  listAccounts(): LocalNcmAccountSummary[] {
    const activeId = this.getActiveNcmId();
    return getAllUsers().map((row) => {
      const profile = parseProfileJson(row.profile_json);
      return {
        ncmId: row.ncm_id,
        nickname: typeof profile?.nickname === 'string' ? profile.nickname : null,
        avatarUrl: typeof profile?.avatarUrl === 'string' ? profile.avatarUrl : null,
        active: row.ncm_id === activeId,
        lastSeenAt: row.last_seen_at
      };
    });
  }

  getSessionSnapshot(): LocalNcmSessionSnapshot {
    const activeId = this.getActiveNcmId();
    const user = activeId ? getUserById(activeId) : null;
    const profile = user ? parseProfileJson(user.profile_json) : null;
    return {
      ok: true,
      hasCookie: Boolean(user),
      activeNcmId: activeId,
      profile,
      accounts: this.listAccounts()
    };
  }

  switchAccount(ncmId: string): LocalNcmSessionSnapshot {
    const trimmed = ncmId.trim();
    const user = getUserById(trimmed);
    if (!user) {
      throw new Error(`未找到本地网易云账号: ${trimmed}`);
    }
    this.setActiveNcmId(trimmed, true);
    return this.getSessionSnapshot();
  }

  logoutActiveAccount(): LocalNcmSessionSnapshot {
    const activeId = this.getActiveNcmId();
    if (activeId) {
      deleteUser(activeId);
    }
    const remaining = getAllUsers();
    const nextId = remaining[0]?.ncm_id ?? null;
    this.setActiveNcmId(nextId, true);
    return this.getSessionSnapshot();
  }

  async createQr(): Promise<{ key: string; qrimg: string; qrurl: string }> {
    return this.anonClient.createLoginQr();
  }

  async checkQr(key: string): Promise<LocalQrStatusResult> {
    const result = await this.anonClient.checkLoginQr(key);
    const code = normalizeQrCode(result.code);

    if (code !== NCM_QR_CODE.AUTHORIZED || !result.cookie) {
      return {
        code,
        hint: NCM_QR_HINT[code],
        message: result.message || QR_MESSAGE[code],
        hasCookie: false
      };
    }

    const authedClient = this.anonClient.withCookie(result.cookie);
    const loginStatus = await authedClient.getLoginStatus();
    const profile = ((loginStatus as { data?: { profile?: Record<string, unknown> | null } })?.data?.profile ?? null);
    const rawUserId = profile && typeof profile === 'object' ? (profile as { userId?: unknown }).userId : undefined;
    const ncmId = rawUserId !== undefined && rawUserId !== null ? String(rawUserId).trim() : '';

    if (!ncmId) {
      return {
        code: NCM_QR_CODE.EXPIRED,
        hint: 'expired',
        message: '无法获取用户信息，请重试',
        hasCookie: false
      };
    }

    const encryptedCookie = encrypt(result.cookie, this.encryptionKey);
    const profileJson = profile ? JSON.stringify(profile) : null;
    upsertUser({ ncmId, encryptedCookie, profileJson });
    ensureUserCorpus(ncmId);
    this.setActiveNcmId(ncmId, true);

    return {
      code: NCM_QR_CODE.AUTHORIZED,
      hint: 'authorized',
      message: '登录成功',
      hasCookie: true,
      ncmId,
      profile
    };
  }

  private setActiveNcmId(ncmId: string | null, notify: boolean): void {
    const db = getDb();
    if (ncmId === null) {
      db.prepare('DELETE FROM meta WHERE key = ?').run(ACTIVE_NCM_ID_META_KEY);
    } else {
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(ACTIVE_NCM_ID_META_KEY, ncmId);
    }
    if (notify) {
      this.onAccountChanged?.(ncmId);
    }
  }
}

function parseProfileJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function normalizeQrCode(raw: number): NcmQrCode {
  switch (raw) {
    case NCM_QR_CODE.EXPIRED:
    case NCM_QR_CODE.WAITING:
    case NCM_QR_CODE.SCANNED:
    case NCM_QR_CODE.AUTHORIZED:
      return raw;
    default:
      return NCM_QR_CODE.EXPIRED;
  }
}
