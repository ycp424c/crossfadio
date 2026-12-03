import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { z } from 'zod';
import { trackSchema } from '@crossfadio/core/server/agent/schema.js';
import { NcmApiError } from '@crossfadio/core/server/ncm/client.js';
import { NCM_ERROR_CODE } from '@crossfadio/core/shared/schema.js';
import {
  createListeningEpisode,
  finalizeListeningEpisode
} from '@crossfadio/core/server/store/listening-episodes.js';
import {
  getPersonalDjContextSnapshot,
  personalDjContextPayloadSchema,
  revokeCurrentPersonalDjContext,
  savePersonalDjContext
} from '@crossfadio/core/server/store/personal-dj-context.js';
import {
  addToQueue,
  compareAndSetQueueStateWithTemporaryBans,
  getQueueStateSnapshot,
  setQueueState,
  type QueueTrack
} from '@crossfadio/core/server/store/queue.js';
import { recordTemporaryQueueBans } from '@crossfadio/core/server/store/temporary-bans.js';
import type { CrossfadioService } from './service.js';

const MAX_BODY_BYTES = 1_048_576;
const SSE_HEARTBEAT_MS = 20_000;

const qrStatusQuerySchema = z.object({
  key: z.string().min(1)
});

const switchAccountBodySchema = z.object({
  ncmId: z.string().min(1)
});

const radioStatePatchSchema = z.object({
  nowPlaying: z.object({
    ncmId: z.string().min(1),
    name: z.string().optional(),
    artists: z.array(z.string()).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    coverImgUrl: z.string().nullable().optional()
  }).nullable().optional(),
  isPlaying: z.boolean().optional(),
  positionSec: z.number().nonnegative().optional(),
  durationSec: z.number().nonnegative().optional(),
  segueEnabled: z.boolean().optional()
});

const queueAppendBodySchema = z.object({
  tracks: z.array(z.object({
    ncmId: z.string().min(1),
    name: z.string().optional(),
    artists: z.array(z.string()).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    coverImgUrl: z.string().nullable().optional()
  })).min(1).max(50),
  position: z.enum(['end', 'after_current']).default('end')
});

const queueReorderBodySchema = z.object({
  queue: z.array(z.object({
    ncmId: z.string().min(1),
    name: z.string().optional(),
    artists: z.array(z.string()).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    coverImgUrl: z.string().nullable().optional()
  })).max(500),
  currentIndex: z.number().int().nonnegative().default(0),
  revision: z.number().int().nonnegative().optional(),
  mutationId: z.string().min(1).optional()
});

const segueTriggerBodySchema = z.object({
  clientRequestId: z.string().min(1).max(128).optional(),
  from: trackSchema,
  to: trackSchema
});

const directiveBodySchema = z.object({
  directive: z.string().trim().min(1).max(400),
  ttlMinutes: z.number().int().min(5).max(720).optional()
});

const feedbackBodySchema = z.object({
  action: z.enum(['like', 'unlike', 'dislike', 'skip', 'complete']),
  track: z.object({
    ncmId: z.string().min(1),
    name: z.string().default(''),
    artists: z.array(z.string()).default([]),
    durationMs: z.number().int().nonnegative().optional()
  }),
  playedSec: z.number().nonnegative().optional(),
  clientEpisodeId: z.string().min(1).max(100).optional()
});

const settingsPutSchema = z.object({
  discoveryMode: z.enum(['explore', 'comfort']).optional(),
  autoFillBatchSize: z.number().int().min(1).max(10).optional(),
  dailyThemeEnabled: z.boolean().optional(),
  ttsVoice: z.string().min(1).max(120).optional(),
  city: z.string().max(120).nullable().optional()
});

export function registerCrossfadioWebRoutes(ctx: Context, service: CrossfadioService): () => void {
  const webServer = ctx.get('webServer');
  if (!webServer) return () => {};
  const prefix = normalizeRoutePrefix(service.config.routePrefix);
  const handler = createCrossfadioWebHandler(service);
  return webServer.register({
    kind: 'prefix',
    path: prefix,
    handler
  });
}

export function createCrossfadioWebHandler(
  service: CrossfadioService
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const prefix = normalizeRoutePrefix(service.config.routePrefix);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const subPath = stripPrefix(url.pathname, prefix);

      // ── Health ────────────────────────────────────────────────────────────
      if (method === 'GET' && subPath === '/health') {
        sendJson(res, 200, {
          ok: true,
          plugin: 'dsh-plugin-crossfadio',
          ncm: service.getNcmStatus(),
          authenticated: Boolean(service.requireActiveNcm())
        });
        return;
      }

      // ── Local NCM Session & Multi-Account ─────────────────────────────────
      if (method === 'GET' && subPath === '/ncm/session') {
        sendJson(res, 200, service.sessionManager.getSessionSnapshot());
        return;
      }

      if (method === 'POST' && subPath === '/ncm/qr') {
        const qr = await service.sessionManager.createQr();
        sendJson(res, 200, { ok: true, ...qr });
        return;
      }

      if (method === 'GET' && subPath === '/ncm/qr/status') {
        const parsed = qrStatusQuerySchema.safeParse({ key: url.searchParams.get('key') ?? '' });
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'missing key query' });
          return;
        }
        const status = await service.sessionManager.checkQr(parsed.data.key);
        sendJson(res, 200, { ok: true, ...status });
        return;
      }

      if (method === 'POST' && subPath === '/ncm/accounts/switch') {
        const body = await readJsonBody(req);
        const parsed = switchAccountBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid ncmId' });
          return;
        }
        const snapshot = service.sessionManager.switchAccount(parsed.data.ncmId);
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'POST' && subPath === '/ncm/logout') {
        const snapshot = service.sessionManager.logoutActiveAccount();
        sendJson(res, 200, snapshot);
        return;
      }

      // ── SSE Real-Time Stream ──────────────────────────────────────────────
      if (method === 'GET' && subPath === '/events') {
        handleSseStream(req, res, service);
        return;
      }

      // ── Audio Static Cache Stream ─────────────────────────────────────────
      if ((method === 'GET' || method === 'HEAD') && subPath.startsWith('/segue/audio/')) {
        const rawRel = decodeURIComponent(subPath.slice('/segue/audio/'.length));
        const filePath = service.segueService.resolveAudioFilePath(rawRel);
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: 'invalid audio path' });
          return;
        }
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { ok: false, error: 'not found' });
          return;
        }
        streamAudioFile(res, filePath, method === 'HEAD');
        return;
      }

      // ── Radio Snapshot & Client Playback Sync ─────────────────────────────
      if (method === 'GET' && (subPath === '/radio/state' || subPath === '/now-next')) {
        sendJson(res, 200, { ok: true, ...service.getRadioSnapshot() });
        return;
      }

      if (method === 'POST' && subPath === '/radio/state') {
        const body = await readJsonBody(req);
        const parsed = radioStatePatchSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid state payload' });
          return;
        }
        const patch: Record<string, unknown> = { ...parsed.data };
        if (parsed.data.nowPlaying) {
          patch.nowPlaying = {
            ncmId: parsed.data.nowPlaying.ncmId,
            name: parsed.data.nowPlaying.name ?? '',
            artists: parsed.data.nowPlaying.artists ?? [],
            durationMs: parsed.data.nowPlaying.durationMs,
            coverImgUrl: parsed.data.nowPlaying.coverImgUrl ?? undefined
          } satisfies QueueTrack;
        }
        service.updateRuntimePlayback(patch);
        sendJson(res, 200, { ok: true, ...service.getRadioSnapshot() });
        return;
      }

      // ── Search (works even before login via anon client) ──────────────────
      if (method === 'GET' && subPath === '/search') {
        const query = url.searchParams.get('q')?.trim() ?? '';
        if (!query) {
          sendJson(res, 400, { ok: false, error: 'missing q query' });
          return;
        }
        const limitRaw = Number(url.searchParams.get('limit') ?? '10');
        const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(20, Math.round(limitRaw))) : 10;
        const tracks = await service.searchPlayableTracks(query, limit);
        sendJson(res, 200, { ok: true, tracks });
        return;
      }

      // ── Routes requiring active local NCM account ─────────────────────────
      const active = service.requireActiveNcm();
      if (!active) {
        sendJson(res, 401, {
          ok: false,
          error: 'ncm_not_logged_in',
          message: '请先扫码登录网易云音乐账号'
        });
        return;
      }
      const { userId, ncmClient } = active;

      // Queue endpoints
      if (method === 'GET' && subPath === '/queue') {
        const snap = getQueueStateSnapshot(userId);
        sendJson(res, 200, {
          ok: true,
          queue: snap.queue,
          currentIndex: snap.currentIndex,
          revision: snap.revision
        });
        return;
      }

      if (method === 'POST' && subPath === '/queue/append') {
        const body = await readJsonBody(req);
        const parsed = queueAppendBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid queue append payload' });
          return;
        }
        const tracks: QueueTrack[] = parsed.data.tracks.map((t) => ({
          ncmId: t.ncmId,
          name: t.name ?? '',
          artists: t.artists ?? [],
          durationMs: t.durationMs,
          coverImgUrl: t.coverImgUrl ?? undefined
        }));
        if (parsed.data.position === 'after_current') {
          for (let i = tracks.length - 1; i >= 0; i -= 1) {
            addToQueue(userId, tracks[i], 'after_current');
          }
        } else {
          for (const t of tracks) {
            addToQueue(userId, t, 'end');
          }
        }
        service.broadcastRadioState();
        const snap = getQueueStateSnapshot(userId);
        sendJson(res, 200, { ok: true, queue: snap.queue, currentIndex: snap.currentIndex, revision: snap.revision });
        return;
      }

      if (method === 'POST' && subPath === '/queue/reorder') {
        const body = await readJsonBody(req);
        const parsed = queueReorderBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid queue reorder payload' });
          return;
        }
        const tracks: QueueTrack[] = parsed.data.queue.map((t) => ({
          ncmId: t.ncmId,
          name: t.name ?? '',
          artists: t.artists ?? [],
          durationMs: t.durationMs,
          coverImgUrl: t.coverImgUrl ?? undefined
        }));
        if (parsed.data.revision !== undefined) {
          const result = compareAndSetQueueStateWithTemporaryBans({
            userId,
            mutationId: parsed.data.mutationId ?? randomUUID(),
            expectedRevision: parsed.data.revision,
            tracks,
            nextCurrentIndex: parsed.data.currentIndex
          });
          if (!result.applied) {
            sendJson(res, 409, { ok: false, error: result.reason ?? 'revision_conflict', snapshot: result.snapshot });
            return;
          }
        } else {
          setQueueState(userId, tracks, parsed.data.currentIndex);
        }
        service.broadcastRadioState();
        const snap = getQueueStateSnapshot(userId);
        sendJson(res, 200, { ok: true, queue: snap.queue, currentIndex: snap.currentIndex, revision: snap.revision });
        return;
      }

      if (method === 'DELETE' && subPath.startsWith('/queue/')) {
        const trackId = decodeURIComponent(subPath.slice('/queue/'.length)).trim();
        if (!trackId) {
          sendJson(res, 400, { ok: false, error: 'missing trackId' });
          return;
        }
        const resControl = await service.applyRadioControl('remove_from_queue', { trackId });
        sendJson(res, 200, { ok: resControl.ok, message: resControl.message, state: resControl.state });
        return;
      }

      if (method === 'POST' && subPath === '/queue/clear') {
        const resControl = await service.applyRadioControl('clear_queue');
        sendJson(res, 200, { ok: resControl.ok, message: resControl.message, state: resControl.state });
        return;
      }

      // DJ Next & Feedback
      if (method === 'POST' && subPath === '/dj/next') {
        if (service.isPickNextRunning()) {
          sendJson(res, 200, { ok: true, running: true });
          return;
        }
        void service.triggerPickNext().catch(() => {});
        sendJson(res, 202, { ok: true, running: true });
        return;
      }

      if (method === 'POST' && subPath === '/dj/feedback') {
        const body = await readJsonBody(req);
        const parsed = feedbackBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid feedback payload' });
          return;
        }
        const { action, track, playedSec, clientEpisodeId } = parsed.data;
        if (action === 'like' || action === 'unlike') {
          await ncmClient.likeTrack(track.ncmId, action === 'like');
        } else if (action === 'dislike') {
          recordTemporaryQueueBans(userId, [{ id: track.ncmId, name: track.name, artists: track.artists }]);
        }

        if (action === 'skip' || action === 'complete' || action === 'dislike') {
          const epId = clientEpisodeId ?? `ep_${Date.now()}_${track.ncmId}`;
          const durationMs = track.durationMs ?? null;
          const created = createListeningEpisode(userId, epId, {
            playerInstanceId: 'dsh-plugin',
            deckId: 'deck-a',
            track: {
              id: track.ncmId,
              name: track.name || track.ncmId,
              artists: track.artists
            },
            durationMs,
            checkpointSeq: 0
          });
          if (created.status === 'accepted') {
            const outcome = action === 'complete' ? 'completed' : 'skipped';
            const listenedMs = Math.round((playedSec ?? 0) * 1000);
            finalizeListeningEpisode(userId, epId, {
              durationMs,
              checkpointSeq: 1,
              positionMs: listenedMs,
              listenedMs,
              outcome
            });
          }
        }
        service.broadcastRadioState();
        sendJson(res, 200, { ok: true });
        return;
      }

      // Track Media URL & Lyric
      const urlMatch = subPath.match(/^\/tracks\/([^/]+)\/url$/);
      if (method === 'GET' && urlMatch) {
        const trackId = decodeURIComponent(urlMatch[1]);
        const songUrl = await ncmClient.getSongUrl(trackId, { qualityCacheKey: userId });
        if (!songUrl?.url) {
          sendJson(res, 404, { ok: false, error: 'song_url_unavailable' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          ncmId: trackId,
          url: songUrl.url,
          br: songUrl.br,
          size: songUrl.size
        });
        return;
      }

      const lyricMatch = subPath.match(/^\/tracks\/([^/]+)\/lyric$/);
      if (method === 'GET' && lyricMatch) {
        const trackId = decodeURIComponent(lyricMatch[1]);
        const lyric = await ncmClient.getLyric(trackId);
        sendJson(res, 200, { ok: true, ncmId: trackId, lyric });
        return;
      }

      // Segue Trigger & SSE
      if (method === 'POST' && subPath === '/segue/trigger') {
        const body = await readJsonBody(req);
        const parsed = segueTriggerBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid segue payload' });
          return;
        }
        if (parsed.data.from.id === parsed.data.to.id) {
          sendJson(res, 400, { ok: false, error: 'from and to must be different tracks' });
          return;
        }
        const ack = service.segueService.triggerSegue({
          userId,
          ncmClient,
          from: parsed.data.from,
          to: parsed.data.to,
          clientRequestId: parsed.data.clientRequestId
        });
        sendJson(res, 200, { ok: true, ...ack });
        return;
      }

      if (method === 'POST' && subPath === '/segue/stream') {
        const body = await readJsonBody(req);
        const parsed = segueTriggerBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid segue payload' });
          return;
        }
        initSseResponse(res);
        const controller = new AbortController();
        req.on('close', () => controller.abort());
        try {
          const meta = await service.segueService.streamSegueSse({
            userId,
            ncmClient,
            from: parsed.data.from,
            to: parsed.data.to,
            clientRequestId: parsed.data.clientRequestId,
            signal: controller.signal,
            emit: (eventType, payload) => writeSseFrame(res, eventType, payload)
          });
          writeSseFrame(res, 'segue.done', meta);
        } catch {
          writeSseFrame(res, 'segue.degraded', { reason: 'error' });
        } finally {
          res.end();
        }
        return;
      }

      // Directive
      if (method === 'GET' && subPath === '/directive') {
        sendJson(res, 200, { ok: true, directive: service.getActiveDirective(userId) });
        return;
      }

      if (method === 'PUT' && subPath === '/directive') {
        const body = await readJsonBody(req);
        const parsed = directiveBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid directive body' });
          return;
        }
        const result = service.setActiveDirective({
          directive: parsed.data.directive,
          ttlMinutes: parsed.data.ttlMinutes
        });
        sendJson(res, 200, { ok: result.ok, directive: result.activeDirective, message: result.message });
        return;
      }

      if (method === 'DELETE' && subPath === '/directive') {
        const result = service.setActiveDirective({ clear: true });
        sendJson(res, 200, { ok: result.ok, directive: null, message: result.message });
        return;
      }

      // Personal DJ Context
      if (method === 'GET' && subPath === '/personal-dj-context') {
        sendJson(res, 200, { ok: true, ...getPersonalDjContextSnapshot(userId) });
        return;
      }

      if (method === 'PUT' && subPath === '/personal-dj-context') {
        const body = await readJsonBody(req);
        const parsed = personalDjContextPayloadSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid personal dj context', details: parsed.error.issues });
          return;
        }
        const saved = savePersonalDjContext({ userId, payload: parsed.data });
        service.broadcastRadioState();
        sendJson(res, 200, { ok: true, current: saved });
        return;
      }

      if (method === 'DELETE' && subPath === '/personal-dj-context') {
        const revoked = revokeCurrentPersonalDjContext(userId);
        service.broadcastRadioState();
        sendJson(res, 200, { ok: true, revoked });
        return;
      }

      // Taste Profile & Analysis
      if (method === 'GET' && subPath === '/taste-profile') {
        sendJson(res, 200, { ok: true, ...service.getTasteSummary() });
        return;
      }

      if (method === 'POST' && subPath === '/taste-analysis') {
        const result = await service.runTasteAnalysis();
        sendJson(res, result.ok ? 200 : 422, result);
        return;
      }

      // Settings (no LLM settings)
      if (method === 'GET' && subPath === '/settings') {
        sendJson(res, 200, { ok: true, settings: service.getSettingsDto(userId) });
        return;
      }

      if (method === 'PUT' && subPath === '/settings') {
        const body = await readJsonBody(req);
        const parsed = settingsPutSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { ok: false, error: 'invalid settings body' });
          return;
        }
        const settings = service.updateSettings(userId, parsed.data);
        sendJson(res, 200, { ok: true, settings });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found', path: subPath });
    } catch (err) {
      if (!res.headersSent) {
        if (err instanceof NcmApiError) {
          const mapped = mapNcmApiError(err);
          sendJson(res, mapped.status, {
            ok: false,
            error: mapped.error,
            message: err.message
          });
          return;
        }
        const message = err instanceof Error ? err.message : 'Internal server error';
        sendJson(res, 500, { ok: false, error: 'internal_error', message });
      }
    }
  };
}

function mapNcmApiError(err: NcmApiError): { status: number; error: string } {
  switch (err.code) {
    case NCM_ERROR_CODE.COOKIE_EXPIRED:
      return { status: 401, error: 'ncm_cookie_expired' };
    case NCM_ERROR_CODE.RATE_LIMITED:
      return { status: 429, error: 'ncm_rate_limited' };
    case NCM_ERROR_CODE.TIMEOUT:
      return { status: 504, error: 'ncm_timeout' };
    default:
      return { status: 502, error: 'ncm_upstream_error' };
  }
}

function handleSseStream(req: IncomingMessage, res: ServerResponse, service: CrossfadioService): void {
  initSseResponse(res);
  writeSseFrame(res, 'hello', {
    ok: true,
    state: service.getRadioSnapshot()
  });

  const unsubscribe = service.subscribe((event) => {
    if (!res.writableEnded) {
      writeSseFrame(res, event.type, event.payload);
    }
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': heartbeat\n\n');
    }
  }, SSE_HEARTBEAT_MS);

  const cleanup = (): void => {
    clearInterval(heartbeat);
    unsubscribe();
    if (!res.writableEnded) {
      res.end();
    }
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
}

function initSseResponse(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
}

function writeSseFrame(res: ServerResponse, eventType: string, payload: Record<string, unknown>): void {
  res.write(`event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body, 'utf8'))
  });
  res.end(body);
}

function streamAudioFile(res: ServerResponse, filePath: string, headOnly = false): void {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.wav'
    ? 'audio/wav'
    : ext === '.ogg' || ext === '.opus'
      ? 'audio/ogg'
      : ext === '.aac'
        ? 'audio/aac'
        : ext === '.flac'
          ? 'audio/flac'
          : 'audio/mpeg';
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': String(stat.size),
    'Cache-Control': 'public, max-age=86400'
  });
  if (headOnly) {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const preParsed = (req as unknown as { body?: unknown }).body;
  if (preParsed !== undefined) return preParsed;

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function normalizeRoutePrefix(prefix: string): string {
  const trimmed = prefix.trim() || '/api/crossfadio';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.length > 1 && withLeading.endsWith('/') ? withLeading.slice(0, -1) : withLeading;
}

function stripPrefix(pathname: string, prefix: string): string {
  if (pathname === prefix) return '/';
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return pathname;
}
