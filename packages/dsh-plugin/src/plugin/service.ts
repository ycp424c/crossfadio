import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { Track } from '@crossfadio/core/server/agent/schema.js';
import { getOrGenerateDailyTheme } from '@crossfadio/core/server/daily-theme.js';
import { DJAgent } from '@crossfadio/core/server/dj-agent/index.js';
import { buildTrackDedupeKey, type DedupeState } from '@crossfadio/core/server/dj/musicAgentPickNextResult.js';
import { createPickReasonCache } from '@crossfadio/core/server/dj/pick-reason-cache.js';
import { createDjPickNextRunner, type DjPickNextRunResult } from '@crossfadio/core/server/dj/pickNextRunner.js';
import { createDjPickNextTelemetry } from '@crossfadio/core/server/dj/pickNextTelemetry.js';
import { narrateSelectionJourney } from '@crossfadio/core/server/dj/selection-journey-narrator.js';
import { createPreferenceExtractionWorker, type PreferenceExtractionWorker } from '@crossfadio/core/server/jobs/preference-extraction-worker.js';
import {
  createSelectionJourneyNarrationWorker,
  type SelectionJourneyNarrationWorker,
  type SelectionNarrationContext
} from '@crossfadio/core/server/jobs/selection-journey-narration-worker.js';
import {
  beginForegroundLlmWork,
  isForegroundLlmBusy,
  registerExternalForegroundBusyCheck,
  registerForegroundLlmPreemptor
} from '@crossfadio/core/server/llm/foreground-activity.js';
import { getLogger } from '@crossfadio/core/server/logger.js';
import { evaluatePlaybackEligibility } from '@crossfadio/core/server/music-agent/playback-eligibility.js';
import {
  enqueuePreferenceExtractionMessage,
  runPreferenceExtractionBatch
} from '@crossfadio/core/server/music-agent/preference-extraction.js';
import { applySelectionIntent, parseSelectionIntent } from '@crossfadio/core/server/music-agent/selection-intent.js';
import type { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { NcmProcessManager } from '@crossfadio/core/server/ncm/spawn.js';
import { listDjConfigurationEntries } from '@crossfadio/core/server/store/dj-configuration.js';
import {
  buildTrackExclusionAliases,
  buildTrackExclusionKey,
  createExplicitExclusion,
  listActiveExplicitExclusions
} from '@crossfadio/core/server/store/explicit-exclusions.js';
import { listRecentListeningEpisodes } from '@crossfadio/core/server/store/listening-episodes.js';
import { saveMessage } from '@crossfadio/core/server/store/messages.js';
import { getCurrentPersonalDjContext } from '@crossfadio/core/server/store/personal-dj-context.js';
import { deletePref, getPref, setPref } from '@crossfadio/core/server/store/prefs.js';
import {
  addToQueue,
  banNcmId,
  getCurrentIndex,
  getQueue,
  getQueueRevision,
  getQueueStateSnapshot,
  setQueueState,
  skipCurrent,
  type QueueTrack
} from '@crossfadio/core/server/store/queue.js';
import { getRecentSegues } from '@crossfadio/core/server/store/segues.js';
import { getSelectionDebugTrace } from '@crossfadio/core/server/store/selection-debug-traces.js';
import type { SelectionJourneyRecord } from '@crossfadio/core/server/store/selection-journeys.js';
import type { SelectionNarrationRecord } from '@crossfadio/core/server/store/selection-narration-outbox.js';
import { getCurrentTasteProfile } from '@crossfadio/core/server/store/taste-profiles.js';
import { recordTemporaryQueueBans } from '@crossfadio/core/server/store/temporary-bans.js';
import { runTasteAnalysisCore } from '@crossfadio/core/server/taste-analysis.js';
import { fetchWeather } from '@crossfadio/core/server/weather.js';
import { parseAutoFillBatchSize, parseDiscoveryMode, type DiscoveryMode } from '@crossfadio/core/shared/dj.js';
import {
  resolveEffectiveVoiceForProvider,
  TENCENT_DEFAULT_VOICE_ID
} from '@crossfadio/core/server/tts/config.js';
import { getTtsVoicePreference, setTtsVoicePreference } from '@crossfadio/core/server/tts/preferences.js';
import { DEFAULT_TTS_VOICE } from '@crossfadio/core/shared/tts.js';
import type { CrossfadioPluginConfig } from './config.js';
import { createDshMusicAgentFactory } from './dsh-agents/selector-subagent.js';
import { CrossfadioSegueService } from './dsh-agents/segue-service.js';
import { createDshLlmAdapter } from './llm-adapter.js';
import { LocalNcmSessionManager, loadOrCreateLocalSecret } from './local-session.js';

export type RadioRuntimeSnapshot = {
  nowPlaying: QueueTrack | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  segueEnabled: boolean;
};

export type ActiveDirectiveDto = {
  text: string;
  expiresAt: string;
} | null;

export type SseEventListener = (event: { type: string; payload: Record<string, unknown> }) => void;

export type CrossfadioServiceOptions = {
  startNcmProcess?: boolean;
  startBackgroundWorkers?: boolean;
};

const DEFAULT_DIRECTIVE_TTL_MINUTES = 90;
const PICK_REASON_TTL_MS = 2 * 60 * 60_000;
const PICK_REASON_MAX_ENTRIES = 1_000;
const DJ_AGENT_TIMEOUT_MS = 135_000;

export class CrossfadioService {
  readonly sessionManager: LocalNcmSessionManager;
  readonly segueService: CrossfadioSegueService;
  private readonly ncmManager: NcmProcessManager | null;
  private readonly listeners = new Set<SseEventListener>();
  private readonly telemetry = createDjPickNextTelemetry();
  private readonly pickReasonCache = createPickReasonCache({
    ttlMs: PICK_REASON_TTL_MS,
    maxEntries: PICK_REASON_MAX_ENTRIES
  });
  private readonly djAgent: DJAgent;
  private readonly pickNextRunner: ReturnType<typeof createDjPickNextRunner>;
  private readonly unregisterForegroundCheck: () => void;
  private readonly backgroundPreemptors: Array<() => void> = [];
  private prefWorker: PreferenceExtractionWorker | null = null;
  private narrationWorker: SelectionJourneyNarrationWorker | null = null;
  private runtimePlayback: RadioRuntimeSnapshot = {
    nowPlaying: null,
    isPlaying: false,
    positionSec: 0,
    durationSec: 0,
    segueEnabled: true
  };
  private disposed = false;

  constructor(
    readonly ctx: Context,
    readonly config: CrossfadioPluginConfig,
    options: CrossfadioServiceOptions = {}
  ) {
    const ncmBaseUrl = resolveNcmBaseUrl(config);
    const localSecret = loadOrCreateLocalSecret(config.dataDir);

    this.sessionManager = new LocalNcmSessionManager({
      ncmBaseUrl,
      localSecret,
      onAccountChanged: (activeNcmId) => {
        this.broadcast({
          type: 'ncm.session',
          activeNcmId,
          session: this.sessionManager.getSessionSnapshot()
        });
        this.broadcastRadioState();
      }
    });

    this.ncmManager = (options.startNcmProcess ?? config.ncm.autoStart)
      ? new NcmProcessManager({
          env: buildNcmChildEnv(config),
          getAppPath: () => resolveNcmWorkspaceRoot(),
          getUserDataPath: () => config.dataDir
        })
      : null;

    this.segueService = new CrossfadioSegueService(
      ctx,
      config,
      (userId, event) => this.broadcastForUser(userId, event),
      (userId, trackId) => this.pickReasonCache.get(userId, trackId)
    );

    this.djAgent = new DJAgent({
      musicAgentFactory: createDshMusicAgentFactory(ctx, config)
    });

    this.pickNextRunner = createDjPickNextRunner({
      getTargetPickCount: (userId) => this.getAutoFillBatchSize(userId),
      getJobTimeoutMs: (count) => (count >= 4 ? 180_000 : 120_000),
      runPickNext: ({ userId, ncmClient, emit, signal }) =>
        this.executeDjPickNext(userId, ncmClient, emit ?? ((e) => this.broadcastForUser(userId, e)), signal)
    });

    this.unregisterForegroundCheck = registerExternalForegroundBusyCheck(() => {
      const agents = this.ctx.get('agents');
      if (!agents) return false;
      return agents.list().some((a) => a.status === 'running');
    });

    if (options.startBackgroundWorkers ?? true) {
      this.startBackgroundWorkers();
    }
    if (this.ncmManager) {
      void this.ncmManager.start().catch((err) => {
        getLogger().warn({ err }, 'Crossfadio NcmProcessManager failed to start');
      });
    }
  }

  requireActiveNcm(): { userId: string; ncmClient: NcmClient } | null {
    return this.sessionManager.getActiveClient();
  }

  subscribe(listener: SseEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  broadcast(payload: Record<string, unknown>): void {
    const eventType = typeof payload.type === 'string' ? payload.type : 'message';
    for (const listener of this.listeners) {
      try {
        listener({ type: eventType, payload });
      } catch {
        // isolate subscriber failures
      }
    }
  }

  broadcastForUser(userId: string, payload: Record<string, unknown>): void {
    const activeId = this.sessionManager.getActiveNcmId();
    if (activeId && activeId !== userId) return;
    this.broadcast({ ...payload, userId });
  }

  getNcmStatus() {
    return this.ncmManager?.getStatus() ?? {
      enabled: false,
      running: false,
      baseUrl: resolveNcmBaseUrl(this.config),
      pid: null,
      lastError: null,
      startedAt: null,
      restartCount: 0,
      command: '',
      args: []
    };
  }

  getActiveDirective(userId: string, now = new Date()): ActiveDirectiveDto {
    const raw = getPref<{ text?: string; expiresAt?: string }>(userId, 'queue.activeDirective');
    if (!raw?.text?.trim() || !raw.expiresAt) return null;
    if (Date.parse(raw.expiresAt) <= now.getTime()) return null;
    return {
      text: raw.text.trim(),
      expiresAt: new Date(raw.expiresAt).toISOString()
    };
  }

  setActiveDirective(input: {
    directive?: string;
    ttlMinutes?: number;
    clear?: boolean;
    excludeArtists?: string[];
    excludeTracks?: Array<{ title: string; artist?: string }>;
  }): {
    ok: boolean;
    message: string;
    activeDirective: ActiveDirectiveDto;
    addedExclusions: number;
  } {
    const active = this.requireActiveNcm();
    if (!active) {
      return {
        ok: false,
        message: '尚未登录网易云音乐账号，请先在左侧「AI DJ 电台」面板或迷你播放器扫码登录。',
        activeDirective: null,
        addedExclusions: 0
      };
    }

    const { userId } = active;
    let addedExclusions = 0;

    for (const artist of input.excludeArtists ?? []) {
      const cleaned = artist.trim();
      if (!cleaned) continue;
      createExplicitExclusion({
        userId,
        entityType: 'artist',
        entityKey: cleaned.toLowerCase(),
        displayName: cleaned,
        sourceKind: 'listener_instruction',
        sourceRef: { sourceId: 'dsh_tool' }
      });
      addedExclusions += 1;
    }

    for (const track of input.excludeTracks ?? []) {
      const title = track.title.trim();
      if (!title) continue;
      const artist = track.artist?.trim() ?? '';
      const key = buildTrackExclusionKey({ provider: null, providerId: null, title, primaryArtist: artist });
      const aliases = buildTrackExclusionAliases({ title, primaryArtist: artist });
      createExplicitExclusion({
        userId,
        entityType: 'track',
        entityKey: key,
        displayName: artist ? `${title} - ${artist}` : title,
        aliases,
        sourceKind: 'listener_instruction',
        sourceRef: { sourceId: 'dsh_tool' }
      });
      addedExclusions += 1;
    }

    if (input.clear) {
      deletePref(userId, 'queue.activeDirective');
      this.broadcastRadioState();
      return {
        ok: true,
        message: '已清除当前听歌主题指令。',
        activeDirective: null,
        addedExclusions
      };
    }

    let nextDirective = this.getActiveDirective(userId);
    if (input.directive?.trim()) {
      const ttlMin = Math.max(5, Math.min(720, Math.round(input.ttlMinutes ?? DEFAULT_DIRECTIVE_TTL_MINUTES)));
      const expiresAt = new Date(Date.now() + ttlMin * 60_000).toISOString();
      const payload = { text: input.directive.trim(), expiresAt };
      setPref(userId, 'queue.activeDirective', payload);
      nextDirective = payload;
    }

    this.broadcastRadioState();
    return {
      ok: true,
      message: nextDirective
        ? `已设定听歌指令：「${nextDirective.text}」`
        : addedExclusions > 0
          ? `已新增 ${addedExclusions} 条排除规则。`
          : '未做变更。',
      activeDirective: nextDirective,
      addedExclusions
    };
  }

  getRadioSnapshot() {
    const session = this.sessionManager.getSessionSnapshot();
    const userId = session.activeNcmId;
    if (!userId) {
      return {
        authenticated: false,
        session,
        nowPlaying: null,
        queue: [] as QueueTrack[],
        currentIndex: 0,
        revision: 0,
        isPlaying: false,
        positionSec: 0,
        durationSec: 0,
        segueEnabled: this.runtimePlayback.segueEnabled,
        activeDirective: null as ActiveDirectiveDto,
        recentSegues: [],
        tasteSummary: null as string | null,
        exclusionsCount: 0
      };
    }

    const queueSnapshot = getQueueStateSnapshot(userId);
    const currentFromQueue = queueSnapshot.queue[queueSnapshot.currentIndex] ?? null;
    const nowPlaying = this.runtimePlayback.nowPlaying ?? currentFromQueue;
    const taste = getCurrentTasteProfile(userId);
    const activeDirective = this.getActiveDirective(userId);
    const recentSegues = getRecentSegues(userId, 5);
    const exclusions = listActiveExplicitExclusions(userId);

    return {
      authenticated: true,
      session,
      nowPlaying,
      queue: queueSnapshot.queue,
      currentIndex: queueSnapshot.currentIndex,
      revision: queueSnapshot.revision,
      isPlaying: this.runtimePlayback.isPlaying,
      positionSec: this.runtimePlayback.positionSec,
      durationSec: this.runtimePlayback.durationSec,
      segueEnabled: this.runtimePlayback.segueEnabled,
      activeDirective,
      recentSegues,
      tasteSummary: taste?.profile.summary ?? null,
      exclusionsCount: exclusions.length
    };
  }

  updateRuntimePlayback(patch: Partial<RadioRuntimeSnapshot>): RadioRuntimeSnapshot {
    this.runtimePlayback = {
      ...this.runtimePlayback,
      ...patch
    };
    this.broadcastRadioState();
    return this.runtimePlayback;
  }

  broadcastRadioState(): void {
    this.broadcast({
      type: 'radio.state',
      state: this.getRadioSnapshot()
    });
  }

  async searchPlayableTracks(query: string, limit = 8): Promise<Array<{
    id: string;
    name: string;
    artists: string[];
    artist: string;
    durationMs: number;
    coverImgUrl: string | null;
    eligible: boolean;
    reason?: string;
  }>> {
    const active = this.requireActiveNcm();
    const client = active?.ncmClient ?? this.sessionManager.getAnonClient();
    const cap = Math.max(1, Math.min(20, limit));
    const hits = await client.searchSongs(query.trim(), Math.min(25, cap * 2));
    if (hits.length === 0) return [];
    const details = await client.getSongDetails(hits.map((h) => String(h.id))).catch(() => []);
    const detailMap = new Map(details.map((d) => [d.id, d]));

    const out: Array<{
      id: string;
      name: string;
      artists: string[];
      artist: string;
      durationMs: number;
      coverImgUrl: string | null;
      eligible: boolean;
      reason?: string;
    }> = [];

    for (const hit of hits) {
      if (out.length >= cap) break;
      const detail = detailMap.get(hit.id);
      const id = String(hit.id);
      const name = detail?.name ?? hit.name;
      const artists = detail?.artists ?? hit.artists;
      const artist = artists.join(' / ');
      const eligibility = evaluatePlaybackEligibility({
        id,
        name,
        artist,
        qualitySignals: detail?.qualitySignals
      });
      out.push({
        id,
        name,
        artists,
        artist,
        durationMs: detail?.durationMs ?? 0,
        coverImgUrl: detail?.coverImgUrl ?? null,
        eligible: eligibility.eligible,
        ...(eligibility.reasons[0] ? { reason: eligibility.reasons[0] } : {})
      });
    }
    return out;
  }

  async recommendAndQueue(input: {
    query: string;
    mode: 'play_now' | 'queue_next' | 'append';
    count?: number;
    reason?: string;
  }): Promise<{
    ok: boolean;
    message: string;
    mode: 'play_now' | 'queue_next' | 'append';
    tracks: QueueTrack[];
  }> {
    const active = this.requireActiveNcm();
    if (!active) {
      return {
        ok: false,
        mode: input.mode,
        tracks: [],
        message: '尚未登录网易云音乐账号，请先在「AI DJ 电台」面板扫码登录。'
      };
    }

    const { userId, ncmClient } = active;
    const count = Math.max(1, Math.min(5, input.count ?? 1));
    const candidates = await this.searchPlayableTracks(input.query, Math.max(8, count * 3));
    const playable = candidates.filter((c) => c.eligible);
    if (playable.length === 0) {
      return {
        ok: false,
        mode: input.mode,
        tracks: [],
        message: `在网易云音乐中未找到「${input.query}」的可播放曲目。`
      };
    }

    // Filter out active explicit exclusions
    const exclusions = listActiveExplicitExclusions(userId);
    const filtered = playable.filter((track) => {
      const artistLower = track.artists.map((a) => a.toLowerCase());
      const titleKey = track.name.toLowerCase();
      return !exclusions.some((ex) => {
        if (ex.entityType === 'artist') {
          return artistLower.some((a) => a.includes(ex.entityKey) || ex.entityKey.includes(a));
        }
        return ex.providerId === track.id || ex.entityKey.includes(titleKey);
      });
    });

    const chosen = (filtered.length > 0 ? filtered : playable).slice(0, count);
    const queueTracks: QueueTrack[] = chosen.map((t) => ({
      ncmId: t.id,
      name: t.name,
      artists: t.artists,
      durationMs: t.durationMs,
      coverImgUrl: t.coverImgUrl ?? undefined
    }));

    const pickReason = input.reason?.trim() || `点播推荐：「${input.query}」`;
    for (const qt of queueTracks) {
      this.pickReasonCache.set(userId, qt.ncmId, pickReason);
    }

    if (input.mode === 'play_now') {
      const first = queueTracks[0];
      const snapshot = getQueueStateSnapshot(userId);
      const nextTracks = [...snapshot.queue];
      const insertIdx = Math.min(nextTracks.length, Math.max(0, snapshot.currentIndex + 1));
      const existingIdx = nextTracks.findIndex((t) => t.ncmId === first.ncmId);
      if (existingIdx >= 0) {
        nextTracks.splice(existingIdx, 1);
      }
      const adjustedIdx = existingIdx >= 0 && existingIdx < insertIdx ? insertIdx - 1 : insertIdx;
      nextTracks.splice(adjustedIdx, 0, ...queueTracks);
      setQueueState(userId, nextTracks, adjustedIdx);
      this.runtimePlayback = {
        ...this.runtimePlayback,
        nowPlaying: first,
        isPlaying: true
      };
      this.broadcast({
        type: 'radio.command',
        command: 'play_track',
        track: first,
        queue: nextTracks,
        currentIndex: adjustedIdx
      });
    } else if (input.mode === 'queue_next') {
      for (let i = queueTracks.length - 1; i >= 0; i -= 1) {
        addToQueue(userId, queueTracks[i], 'after_current');
      }
      this.broadcast({
        type: 'radio.command',
        command: 'queue_updated',
        queue: getQueue(userId),
        currentIndex: getCurrentIndex(userId)
      });
    } else {
      for (const qt of queueTracks) {
        addToQueue(userId, qt, 'end');
      }
      this.broadcast({
        type: 'radio.command',
        command: 'queue_updated',
        queue: getQueue(userId),
        currentIndex: getCurrentIndex(userId)
      });
    }

    this.broadcastRadioState();

    // Ensure playback URL hint works cleanly in response
    void ncmClient;

    const actionText = input.mode === 'play_now' ? '已立即切换播放' : input.mode === 'queue_next' ? '已插播到下一首' : '已加入待播队列';
    return {
      ok: true,
      mode: input.mode,
      tracks: queueTracks,
      message: `${actionText}：${queueTracks.map((t) => `${t.name ?? t.ncmId} - ${(t.artists ?? []).join('/')}`).join('、')}`
    };
  }

  async applyRadioControl(
    action: 'play' | 'pause' | 'next' | 'remove_from_queue' | 'clear_queue' | 'refill_queue' | 'like_current' | 'dislike_current' | 'toggle_segue',
    payload: { trackId?: string; segueEnabled?: boolean } = {}
  ): Promise<{ ok: boolean; message: string; state: ReturnType<CrossfadioService['getRadioSnapshot']> }> {
    const active = this.requireActiveNcm();
    if (!active) {
      return {
        ok: false,
        message: '尚未登录网易云音乐账号，请先在「AI DJ 电台」面板扫码登录。',
        state: this.getRadioSnapshot()
      };
    }

    const { userId, ncmClient } = active;
    switch (action) {
      case 'play':
        this.runtimePlayback.isPlaying = true;
        this.broadcast({ type: 'radio.command', command: 'play' });
        this.broadcastRadioState();
        return { ok: true, message: '已发送继续播放指令。', state: this.getRadioSnapshot() };

      case 'pause':
        this.runtimePlayback.isPlaying = false;
        this.broadcast({ type: 'radio.command', command: 'pause' });
        this.broadcastRadioState();
        return { ok: true, message: '已发送暂停播放指令。', state: this.getRadioSnapshot() };

      case 'next': {
        skipCurrent(userId);
        const snap = getQueueStateSnapshot(userId);
        const nextTrack = snap.queue[snap.currentIndex] ?? null;
        this.runtimePlayback.nowPlaying = nextTrack;
        this.broadcast({ type: 'radio.command', command: 'next', track: nextTrack });
        this.broadcastRadioState();
        return {
          ok: true,
          message: nextTrack ? `已切到下一首：${nextTrack.name ?? nextTrack.ncmId}` : '已跳过当前曲目，正在为你补充队列。',
          state: this.getRadioSnapshot()
        };
      }

      case 'remove_from_queue': {
        const targetId = payload.trackId?.trim();
        if (!targetId) {
          return { ok: false, message: '缺少要移除的 trackId。', state: this.getRadioSnapshot() };
        }
        const snap = getQueueStateSnapshot(userId);
        const filtered = snap.queue.filter((t) => t.ncmId !== targetId);
        const currentTrack = snap.queue[snap.currentIndex];
        const nextIdx = currentTrack
          ? Math.max(0, filtered.findIndex((t) => t.ncmId === currentTrack.ncmId))
          : 0;
        setQueueState(userId, filtered, Math.min(nextIdx, Math.max(0, filtered.length - 1)));
        recordTemporaryQueueBans(userId, [{ id: targetId }]);
        this.broadcast({ type: 'radio.command', command: 'queue_updated', queue: filtered });
        this.broadcastRadioState();
        return { ok: true, message: `已从队列移除曲目 ${targetId}。`, state: this.getRadioSnapshot() };
      }

      case 'clear_queue': {
        const snap = getQueueStateSnapshot(userId);
        const currentTrack = snap.queue[snap.currentIndex] ?? this.runtimePlayback.nowPlaying;
        const kept = currentTrack ? [currentTrack] : [];
        setQueueState(userId, kept, 0);
        this.broadcast({ type: 'radio.command', command: 'queue_updated', queue: kept, currentIndex: 0 });
        this.broadcastRadioState();
        return { ok: true, message: '已清空后续待播队列（保留当前正在播放的曲目）。', state: this.getRadioSnapshot() };
      }

      case 'refill_queue': {
        const result = await this.triggerPickNext();
        return {
          ok: true,
          message: result.status === 'already-running' ? 'DJ 正在为你挑选下一批曲目…' : '已完成本轮智能补歌。',
          state: this.getRadioSnapshot()
        };
      }

      case 'like_current': {
        const current = this.getRadioSnapshot().nowPlaying;
        if (!current) {
          return { ok: false, message: '当前没有正在播放的曲目。', state: this.getRadioSnapshot() };
        }
        await ncmClient.likeTrack(current.ncmId, true);
        return { ok: true, message: `已红心收藏《${current.name ?? current.ncmId}》。`, state: this.getRadioSnapshot() };
      }

      case 'dislike_current': {
        const current = this.getRadioSnapshot().nowPlaying;
        if (!current) {
          return { ok: false, message: '当前没有正在播放的曲目。', state: this.getRadioSnapshot() };
        }
        const artists = current.artists ?? [];
        banNcmId(userId, current.ncmId);
        recordTemporaryQueueBans(userId, [{ id: current.ncmId, name: current.name ?? current.ncmId, artists }]);
        createExplicitExclusion({
          userId,
          entityType: 'track',
          entityKey: buildTrackExclusionKey({
            provider: 'ncm',
            providerId: current.ncmId,
            title: current.name ?? current.ncmId,
            primaryArtist: artists[0] ?? ''
          }),
          provider: 'ncm',
          providerId: current.ncmId,
          displayName: current.name ?? current.ncmId,
          sourceKind: 'listener_instruction',
          sourceRef: { sourceId: 'dislike_control' }
        });
        skipCurrent(userId);
        this.broadcast({ type: 'radio.command', command: 'next' });
        this.broadcastRadioState();
        return { ok: true, message: `已标记不喜欢《${current.name}》并切至下一首。`, state: this.getRadioSnapshot() };
      }

      case 'toggle_segue': {
        const nextVal = payload.segueEnabled ?? !this.runtimePlayback.segueEnabled;
        this.runtimePlayback.segueEnabled = nextVal;
        this.broadcastRadioState();
        return { ok: true, message: `AI DJ 串场词已${nextVal ? '开启' : '关闭'}。`, state: this.getRadioSnapshot() };
      }
    }
  }

  async triggerPickNext(signal?: AbortSignal): Promise<DjPickNextRunResult> {
    const active = this.requireActiveNcm();
    if (!active) {
      throw new Error('尚未登录网易云音乐账号');
    }
    const { userId, ncmClient } = active;
    return this.pickNextRunner.run({
      userId,
      ncmClient,
      signal,
      emit: (event) => this.broadcastForUser(userId, event)
    });
  }

  isPickNextRunning(): boolean {
    const activeId = this.sessionManager.getActiveNcmId();
    return activeId ? this.pickNextRunner.isRunning(activeId) : false;
  }

  getTasteSummary() {
    const active = this.requireActiveNcm();
    if (!active) return null;
    const { userId } = active;
    const taste = getCurrentTasteProfile(userId);
    const personalContext = getCurrentPersonalDjContext(userId);
    const exclusions = listActiveExplicitExclusions(userId);
    const recentEpisodes = listRecentListeningEpisodes(userId, 15);
    const directive = this.getActiveDirective(userId);

    return {
      userId,
      tasteProfile: taste?.profile ?? null,
      tasteUpdatedAt: taste?.generatedAt ?? null,
      personalContext: personalContext?.payload ?? null,
      activeDirective: directive,
      exclusions,
      recentEpisodes
    };
  }

  async runTasteAnalysis(): Promise<{ ok: boolean; summary: string | null; message: string }> {
    const active = this.requireActiveNcm();
    if (!active) {
      return { ok: false, summary: null, message: '尚未登录网易云音乐账号。' };
    }
    const llmClient = createDshLlmAdapter(this.ctx, this.config, {
      role: 'background',
      purpose: 'crossfadio:taste-analysis'
    });
    const summary = await runTasteAnalysisCore({
      userId: active.userId,
      ncmClient: active.ncmClient,
      llmClient
    });
    this.broadcastRadioState();
    return summary
      ? { ok: true, summary, message: '已完成个人红心品味深度分析并更新品味档案。' }
      : { ok: false, summary: null, message: '红心曲库不足或分析过程未能生成结果。' };
  }

  getSettingsDto(userId: string) {
    const provider = this.config.tts.provider;
    const storedVoice = getTtsVoicePreference(userId, provider);
    const fallbackVoice = provider === 'tencent-cloud'
      ? this.config.tts.voiceDefault || TENCENT_DEFAULT_VOICE_ID
      : this.config.tts.voiceDefault || DEFAULT_TTS_VOICE;
    const ttsVoice = resolveEffectiveVoiceForProvider(storedVoice || fallbackVoice, provider, fallbackVoice);

    return {
      discoveryMode: this.getDiscoveryMode(userId),
      autoFillBatchSize: this.getAutoFillBatchSize(userId),
      dailyThemeEnabled: getPref<boolean>(userId, 'dailyTheme.enabled') !== false,
      lyricsSelectionMode: this.config.lyricsSelectionMode,
      tts: {
        enabled: this.config.tts.enabled,
        provider,
        voice: ttsVoice
      },
      city: getPref<string>(userId, 'location.city') ?? null
    };
  }

  updateSettings(userId: string, patch: {
    discoveryMode?: DiscoveryMode;
    autoFillBatchSize?: number;
    dailyThemeEnabled?: boolean;
    ttsVoice?: string;
    city?: string | null;
  }) {
    if (patch.discoveryMode !== undefined) {
      setPref(userId, 'discovery.mode', parseDiscoveryMode(patch.discoveryMode));
    }
    if (patch.autoFillBatchSize !== undefined) {
      setPref(userId, 'dj.autoFillBatchSize', parseAutoFillBatchSize(patch.autoFillBatchSize));
    }
    if (patch.dailyThemeEnabled !== undefined) {
      setPref(userId, 'dailyTheme.enabled', patch.dailyThemeEnabled);
    }
    if (patch.ttsVoice?.trim()) {
      setTtsVoicePreference(userId, this.config.tts.provider, patch.ttsVoice.trim());
    }
    if (patch.city !== undefined) {
      if (patch.city && patch.city.trim()) {
        setPref(userId, 'location.city', patch.city.trim());
      } else {
        deletePref(userId, 'location.city');
      }
    }
    this.broadcastRadioState();
    return this.getSettingsDto(userId);
  }

  async ingestChatMessage(text: string): Promise<void> {
    const cleaned = text.trim();
    if (!cleaned || this.disposed) return;
    const active = this.requireActiveNcm();
    if (!active) return;

    const { userId, ncmClient } = active;
    try {
      const messageId = saveMessage(userId, 'user', cleaned);
      enqueuePreferenceExtractionMessage({ userId, messageId });
      const intent = parseSelectionIntent(cleaned);
      if (intent.type !== 'none') {
        await applySelectionIntent({
          userId,
          text: cleaned,
          ncmClient,
          sourceRef: { messageId }
        });
      }
    } catch (err) {
      getLogger().warn({ err }, 'Crossfadio passive chat preference ingestion failed');
    }
  }

  async getDailyThemeAndWeather(userId: string) {
    const city = getPref<string>(userId, 'location.city');
    const [weather, dailyTheme] = await Promise.all([
      city ? fetchWeather(city).catch(() => null) : Promise.resolve(null),
      getOrGenerateDailyTheme({
        llmClient: createDshLlmAdapter(this.ctx, this.config, {
          role: 'background',
          disableThinking: true,
          purpose: 'crossfadio:daily-theme'
        })
      }).catch(() => null)
    ]);
    return { weather, dailyTheme };
  }

  getDiscoveryMode(userId: string): DiscoveryMode {
    return parseDiscoveryMode(getPref<DiscoveryMode>(userId, 'discovery.mode'));
  }

  getAutoFillBatchSize(userId: string): number {
    return parseAutoFillBatchSize(getPref<number>(userId, 'dj.autoFillBatchSize'));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.unregisterForegroundCheck();
    for (const unreg of this.backgroundPreemptors.splice(0)) {
      unreg();
    }
    await Promise.all([
      this.prefWorker?.stop() ?? Promise.resolve(),
      this.narrationWorker?.stop() ?? Promise.resolve()
    ]);
    this.segueService.dispose();
    this.ncmManager?.stop();
    this.listeners.clear();
  }

  private async executeDjPickNext(
    userId: string,
    ncmClient: NcmClient,
    emit: (event: Record<string, unknown>) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const logger = getLogger();
    const startedAt = Date.now();
    const targetPickCount = this.getAutoFillBatchSize(userId);
    const discoveryMode = this.getDiscoveryMode(userId);
    const excludeState = getQueueDedupeState(userId);
    const initialQueueLength = getQueue(userId).length;
    const initialQueueRevision = getQueueRevision(userId);

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(new Error('dj-pick-next-timeout')), DJ_AGENT_TIMEOUT_MS);
    const onParentAbort = (): void => timeoutController.abort(signal?.reason ?? new Error('aborted'));
    if (signal) {
      if (signal.aborted) onParentAbort();
      else signal.addEventListener('abort', onParentAbort, { once: true });
    }

    const releaseForeground = beginForegroundLlmWork();
    try {
      const result = await this.djAgent.pickNext({
        userId,
        ncmClient,
        includeDailyTheme: getPref<boolean>(userId, 'dailyTheme.enabled') !== false,
        signal: timeoutController.signal,
        excludeState,
        initialQueueLength,
        initialQueueRevision,
        targetPickCount,
        startedAt,
        discoveryMode,
        emit,
        broadcastAppended: this.telemetry.broadcastAppended,
        logger,
        setPickReason: (trackId, reason) => this.pickReasonCache.set(userId, trackId, reason),
        recordRouteOutcome: this.telemetry.recordFallbackStats,
        fallbackStatsSnapshot: this.telemetry.fallbackStats.snapshot
      });
      if (timeoutController.signal.aborted) return;
      if (result.status !== 'handled') {
        emit({
          type: 'dj.pick-next.done',
          added: false,
          addedCount: 0,
          targetCount: targetPickCount,
          reason: result.output.status
        });
      }
      this.broadcastRadioState();
    } catch (err) {
      if (signal?.aborted) return;
      logger.warn({ err }, 'DSH Crossfadio pickNext failed');
      emit({
        type: 'dj.pick-next.done',
        added: false,
        addedCount: 0,
        targetCount: targetPickCount,
        reason: 'selection-error'
      });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
      releaseForeground();
    }
  }

  private startBackgroundWorkers(): void {
    const backgroundLlm = createDshLlmAdapter(this.ctx, this.config, {
      role: 'background',
      disableThinking: true,
      purpose: 'crossfadio:background'
    });

    const prefWorker = createPreferenceExtractionWorker({
      processBatch: (batch, signal) => runPreferenceExtractionBatch({
        batch,
        signal,
        client: backgroundLlm
      }),
      isForegroundLlmBusy,
      onError: (err) => getLogger().warn({ err }, 'Preference extraction worker error')
    });
    this.prefWorker = prefWorker;
    this.backgroundPreemptors.push(registerForegroundLlmPreemptor(() => prefWorker.preempt()));
    prefWorker.start();

    const narrationWorker = createSelectionJourneyNarrationWorker({
      loadContext: loadSelectionNarrationContext,
      narrate: async ({ journey, signal, ...context }) => narrateSelectionJourney({
        client: backgroundLlm,
        journey,
        trace: context.trace,
        djPersona: context.djPersona,
        toneTags: context.toneTags,
        entityWhitelist: context.entityWhitelist,
        signal
      }),
      publish: (userId, event) => this.broadcastForUser(userId, event as unknown as Record<string, unknown>),
      isForegroundLlmBusy,
      onError: (err) => getLogger().warn({ err }, 'Selection narration worker error')
    });
    this.narrationWorker = narrationWorker;
    this.backgroundPreemptors.push(registerForegroundLlmPreemptor(() => narrationWorker.preempt()));
    narrationWorker.start();
  }
}

export function resolveNcmBaseUrl(config: CrossfadioPluginConfig): string {
  if (!config.ncm.autoStart && config.ncm.baseUrl?.trim()) {
    return config.ncm.baseUrl.trim();
  }
  return `http://127.0.0.1:${config.ncm.port}`;
}

export function queueTrackToTrack(track: QueueTrack): Track {
  return {
    id: track.ncmId,
    name: track.name ?? track.ncmId,
    artist: (track.artists ?? []).join(' / ')
  };
}

function getQueueDedupeState(userId: string): DedupeState {
  const queue = getQueue(userId);
  const currentIndex = getCurrentIndex(userId);
  const relevantQueue = queue.slice(Math.max(0, currentIndex));
  const ids = new Set(relevantQueue.map((track) => track.ncmId));
  const dedupeKeys = new Set<string>();
  for (const track of relevantQueue) {
    const key = buildTrackDedupeKey({
      id: track.ncmId,
      name: track.name,
      artists: track.artists
    });
    if (key) dedupeKeys.add(key);
  }
  return { ids, dedupeKeys };
}

function loadSelectionNarrationContext(
  record: SelectionNarrationRecord,
  journey: SelectionJourneyRecord
): SelectionNarrationContext {
  const trace = getSelectionDebugTrace(record.userId, record.runId)?.trace;
  if (!trace) throw new Error('selection_narration_trace_missing');

  const configuration = listDjConfigurationEntries(record.userId);
  const persona = configuration.find((entry) => entry.kind === 'persona' && entry.entryKey === 'default');
  const tone = configuration.find((entry) => entry.kind === 'narration_tone' && entry.entryKey === 'default');

  const personaText = typeof persona?.value === 'string'
    ? persona.value.trim().slice(0, 4_000)
    : typeof (persona?.value as { text?: unknown } | undefined)?.text === 'string'
      ? String((persona?.value as { text: string }).text).trim().slice(0, 4_000)
      : '';

  const rawTags = Array.isArray(tone?.value)
    ? tone.value
    : Array.isArray((tone?.value as { tags?: unknown } | undefined)?.tags)
      ? (tone?.value as { tags: unknown[] }).tags
      : [];
  const toneTags = [...new Set(rawTags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean))].slice(0, 12);

  const entities = [
    ...journey.snapshot.candidates.map((c) => ({ id: c.id, name: c.name, artist: c.artist })),
    ...journey.snapshot.selections.map((s) => ({ id: s.trackId, name: s.trackName, artist: s.artist }))
  ];

  return {
    userId: record.userId,
    trace,
    djPersona: personaText || '一位温暖、简洁、尊重用户边界的 DJ',
    toneTags,
    entityWhitelist: [...new Map(entities.map((e) => [e.id, e])).values()]
  };
}

function resolveNcmWorkspaceRoot(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(cursor, 'node_modules', '.bin', 'NeteaseCloudMusicApi'))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return process.cwd();
}

const NCM_PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy'
] as const;

/** Builds child env for domestic NeteaseCloudMusicApi without inherited proxy variables. */
function buildNcmChildEnv(config: CrossfadioPluginConfig): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of NCM_PROXY_ENV_KEYS) {
    delete childEnv[key];
  }
  childEnv.CROSSFADIO_NCM_AUTOSTART = 'true';
  childEnv.CROSSFADIO_NCM_PORT = String(config.ncm.port);
  if (config.ncm.command) {
    childEnv.CROSSFADIO_NCM_COMMAND = config.ncm.command;
  }
  if (config.ncm.args?.length) {
    childEnv.CROSSFADIO_NCM_ARGS = config.ncm.args.join(' ');
  }
  return childEnv;
}
