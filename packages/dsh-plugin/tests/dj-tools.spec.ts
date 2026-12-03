import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAppDataDirOverride } from '@crossfadio/core/server/app-paths.js';
import { closeDb, initDb } from '@crossfadio/core/server/store/db.js';
import { upsertUser } from '@crossfadio/core/server/store/users.js';
import { encrypt, deriveKey } from '@crossfadio/core/server/crypto.js';
import { Config } from '../src/plugin/config.js';
import { loadOrCreateLocalSecret } from '../src/plugin/local-session.js';
import { CrossfadioService } from '../src/plugin/service.js';
import { createCrossfadioTools } from '../src/plugin/dsh-tools/dj-tools.js';

describe('Crossfadio native DSH DJ tools', () => {
  let tempDir = '';
  let service: CrossfadioService | null = null;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-dj-tools-'));
    setAppDataDirOverride(tempDir);
    initDb({ dbPath: path.join(tempDir, 'crossfadio.sqlite') });

    const ctx = {
      get: () => undefined
    } as unknown as Context;

    service = new CrossfadioService(
      ctx,
      Config({ dataDir: tempDir, ncm: { autoStart: false, port: 3000 } } as never),
      { startNcmProcess: false, startBackgroundWorkers: false }
    );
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

  it('prompts for QR login when no local NCM account is signed in', async () => {
    const tools = createCrossfadioTools(service!);
    const nowPlayingTool = tools.find((t) => t.name === 'crossfadio_now_playing')!;
    const res = (await nowPlayingTool.execute({}, {} as never)) as {
      authenticated: boolean;
      message: string;
    };
    expect(res.authenticated).toBe(false);
    expect(res.message).toContain('扫码登录');
  });

  it('sets active directive, exclusions, controls playback, and searches/recommends tracks with presentationMeta', async () => {
    const secret = loadOrCreateLocalSecret(tempDir);
    const encCookie = encrypt('MUSIC_U=testcookie', deriveKey(secret));
    upsertUser({
      ncmId: '888001',
      encryptedCookie: encCookie,
      profileJson: JSON.stringify({ userId: 888001, nickname: 'Tester' })
    });

    const events: Array<Record<string, unknown>> = [];
    service!.subscribe((ev) => events.push(ev));

    // Stub searchPlayableTracks cleanly so no real network call is needed
    service!.searchPlayableTracks = async (query) => [
      {
        id: '5501',
        name: `City Night (${query})`,
        artists: ['Tatsuro Yamashita'],
        artist: 'Tatsuro Yamashita',
        durationMs: 245_000,
        coverImgUrl: 'https://example.com/cover.jpg',
        eligible: true
      }
    ];

    const tools = createCrossfadioTools(service!);
    const directiveTool = tools.find((t) => t.name === 'crossfadio_set_directive')!;
    const recommendTool = tools.find((t) => t.name === 'crossfadio_recommend')!;
    const nowPlayingTool = tools.find((t) => t.name === 'crossfadio_now_playing')!;
    const controlTool = tools.find((t) => t.name === 'crossfadio_control')!;

    const dirRes = (await directiveTool.execute(
      { directive: '多放 80s City Pop', ttlMinutes: 60, excludeArtists: ['SpamArtist'] },
      {} as never
    )) as { ok: boolean; activeDirective: string; addedExclusions: number };
    expect(dirRes.ok).toBe(true);
    expect(dirRes.activeDirective).toBe('多放 80s City Pop');
    expect(dirRes.addedExclusions).toBe(1);

    const recArgs = { query: 'Ride on Time', mode: 'play_now', reason: '夜间律动' };
    const recRes = (await recommendTool.execute(recArgs, {} as never)) as {
      ok: boolean;
      tracks: Array<{ ncmId: string; name: string }>;
    };
    expect(recRes.ok).toBe(true);
    expect(recRes.tracks[0]?.ncmId).toBe('5501');

    const meta = recommendTool.output.presentationMeta?.(recArgs, recRes as never) as {
      tracks?: unknown[];
    };
    expect(Array.isArray(meta?.tracks)).toBe(true);
    expect(events.some((e) => e.type === 'radio.command')).toBe(true);

    const nowRes = (await nowPlayingTool.execute({}, {} as never)) as {
      authenticated: boolean;
      nowPlaying?: { id: string };
      activeDirective?: string;
    };
    expect(nowRes.authenticated).toBe(true);
    expect(nowRes.nowPlaying?.id).toBe('5501');
    expect(nowRes.activeDirective).toBe('多放 80s City Pop');

    const ctrlRes = (await controlTool.execute({ action: 'pause' }, {} as never)) as { ok: boolean };
    expect(ctrlRes.ok).toBe(true);
    expect(service!.getRadioSnapshot().isPlaying).toBe(false);
  });
});
