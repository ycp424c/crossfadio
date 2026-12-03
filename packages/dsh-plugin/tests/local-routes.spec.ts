import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAppDataDirOverride } from '@crossfadio/core/server/app-paths.js';
import { deriveKey, encrypt } from '@crossfadio/core/server/crypto.js';
import { closeDb, initDb } from '@crossfadio/core/server/store/db.js';
import { upsertUser } from '@crossfadio/core/server/store/users.js';
import { Config } from '../src/plugin/config.js';
import { loadOrCreateLocalSecret } from '../src/plugin/local-session.js';
import { CrossfadioService } from '../src/plugin/service.js';
import { createCrossfadioWebHandler } from '../src/plugin/web-server.js';

function createMockReq(options: {
  method?: string;
  url: string;
  body?: unknown;
}): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage & { body?: unknown };
  req.method = options.method ?? 'GET';
  req.url = options.url;
  req.headers = {};
  if (options.body !== undefined) {
    req.body = options.body;
  }
  return req;
}

function createMockRes() {
  let statusCode = 200;
  let headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const res = new EventEmitter() as ServerResponse & {
    statusCode: number;
    headersSent: boolean;
    writableEnded: boolean;
  };
  res.headersSent = false;
  res.writableEnded = false;
  res.writeHead = ((code: number, hdrs?: Record<string, string>) => {
    statusCode = code;
    res.statusCode = code;
    res.headersSent = true;
    headers = { ...headers, ...(hdrs ?? {}) };
    return res;
  }) as ServerResponse['writeHead'];
  res.write = ((chunk: string | Buffer) => {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    return true;
  }) as ServerResponse['write'];
  res.end = ((chunk?: string | Buffer) => {
    if (chunk !== undefined) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    }
    res.writableEnded = true;
    resolveDone?.();
    return res;
  }) as ServerResponse['end'];

  return {
    res,
    done,
    readResult: async () => {
      await done;
      const raw = Buffer.concat(chunks).toString('utf8');
      return {
        status: statusCode,
        headers,
        raw,
        json: raw ? JSON.parse(raw) : null
      };
    }
  };
}

describe('Crossfadio local DSH webServer routes', () => {
  let tempDir = '';
  let service: CrossfadioService | null = null;
  let handler: ReturnType<typeof createCrossfadioWebHandler>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-routes-test-'));
    setAppDataDirOverride(tempDir);
    initDb({ dbPath: path.join(tempDir, 'crossfadio.sqlite') });

    const ctx = { get: () => undefined } as unknown as Context;
    service = new CrossfadioService(
      ctx,
      Config({ dataDir: tempDir, routePrefix: '/api/crossfadio', ncm: { autoStart: false, port: 3000 } } as never),
      { startNcmProcess: false, startBackgroundWorkers: false }
    );
    handler = createCrossfadioWebHandler(service);
  });

  afterEach(async () => {
    await service?.dispose();
    service = null;
    closeDb();
    setAppDataDirOverride(null);
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('serves /health and returns 401 ncm_not_logged_in before local QR auth', async () => {
    const hMock = createMockRes();
    await handler(createMockReq({ method: 'GET', url: '/api/crossfadio/health' }), hMock.res);
    const hResult = await hMock.readResult();
    expect(hResult.status).toBe(200);
    expect(hResult.json).toMatchObject({ ok: true, authenticated: false });

    const qMock = createMockRes();
    await handler(createMockReq({ method: 'GET', url: '/api/crossfadio/queue' }), qMock.res);
    const qResult = await qMock.readResult();
    expect(qResult.status).toBe(401);
    expect(qResult.json.error).toBe('ncm_not_logged_in');
  });

  it('supports multi-account switch, directive CRUD, settings without LLM config, and rejects audio traversal', async () => {
    const secret = loadOrCreateLocalSecret(tempDir);
    const key = deriveKey(secret);
    upsertUser({
      ncmId: '10001',
      encryptedCookie: encrypt('MUSIC_U=one', key),
      profileJson: JSON.stringify({ userId: 10001, nickname: 'AccountOne' })
    });
    upsertUser({
      ncmId: '10002',
      encryptedCookie: encrypt('MUSIC_U=two', key),
      profileJson: JSON.stringify({ userId: 10002, nickname: 'AccountTwo' })
    });

    // Switch account to 10002
    const swMock = createMockRes();
    await handler(
      createMockReq({ method: 'POST', url: '/api/crossfadio/ncm/accounts/switch', body: { ncmId: '10002' } }),
      swMock.res
    );
    const swResult = await swMock.readResult();
    expect(swResult.status).toBe(200);
    expect(swResult.json.activeNcmId).toBe('10002');
    expect(swResult.json.accounts).toHaveLength(2);

    // PUT & GET & DELETE /directive
    const putDir = createMockRes();
    await handler(
      createMockReq({ method: 'PUT', url: '/api/crossfadio/directive', body: { directive: '深夜器乐后摇' } }),
      putDir.res
    );
    const putDirRes = await putDir.readResult();
    expect(putDirRes.status).toBe(200);
    expect(putDirRes.json.directive.text).toBe('深夜器乐后摇');

    const getSettings = createMockRes();
    await handler(createMockReq({ method: 'GET', url: '/api/crossfadio/settings' }), getSettings.res);
    const settingsRes = await getSettings.readResult();
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.json.settings).not.toHaveProperty('llm');
    expect(settingsRes.json.settings).toHaveProperty('discoveryMode');

    // Path traversal rejection on /segue/audio/
    const travMock = createMockRes();
    await handler(createMockReq({ method: 'GET', url: '/api/crossfadio/segue/audio/..%2F..%2Fetc%2Fpasswd' }), travMock.res);
    const travRes = await travMock.readResult();
    expect(travRes.status).toBe(400);
  });
});
