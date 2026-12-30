import { create } from 'zustand';
import { getActiveLyricIndex, parseSyncedLyrics, type SyncedLyricLine } from '@crossfadio/core/audio/lyrics.js';
import { DEFAULT_CROSSFADE_SEC, getPrefetchDecision } from '@crossfadio/core/audio/prefetch.js';
import { shouldStartSegueAudio } from '@crossfadio/core/audio/seguePlayback.js';
import {
  createBrowserSegueVoiceGainController,
  type SegueVoiceGainController
} from '@crossfadio/core/audio/segueVoiceGain.js';
import {
  crossfadioApi,
  type CrossfadioSettingsDto,
  type LocalSessionDto,
  type QueueTrackDto,
  type RadioSnapshotDto,
  type TasteSummaryResponseDto
} from '../api';
import { connectCrossfadioSse } from '../sse';

type SeguePair = {
  fromTrackId: string;
  toTrackId: string;
};

type SegueRequest = SeguePair & {
  clientRequestId: string;
  requestId: string | null;
  settled: boolean;
};

export type ActiveSegueState = {
  requestId: string | null;
  say: string;
  audioUrl: string | null;
  speechDurationSec: number;
  fromTrackId: string | null;
  toTrackId: string | null;
  startedPlayback: boolean;
  ready: boolean;
};

export interface CrossfadioRadioStore {
  initialized: boolean;
  sseConnected: boolean;
  authenticated: boolean;
  session: LocalSessionDto | null;
  nowPlaying: QueueTrackDto | null;
  queue: QueueTrackDto[];
  currentIndex: number;
  revision: number;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  segueEnabled: boolean;
  activeSegue: ActiveSegueState | null;
  syncedLyrics: SyncedLyricLine[];
  activeLyricIndex: number;
  activeDirective: { text: string; expiresAt: string } | null;
  tasteSummary: string | null;
  tasteDetails: TasteSummaryResponseDto | null;
  settings: CrossfadioSettingsDto | null;
  djBusy: boolean;
  autoRefillCooldown: { key: string; until: number } | null;
  djProgressText: string | null;
  errorMessage: string | null;
  likedIds: Record<string, boolean>;

  initRuntime: () => () => void;
  refreshState: () => Promise<void>;
  playTrack: (track: QueueTrackDto, indexInQueue?: number) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  playNext: (reason?: 'skip' | 'complete' | 'dislike') => Promise<void>;
  seekTo: (sec: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleLikeCurrent: () => Promise<void>;
  dislikeCurrent: () => Promise<void>;
  toggleSegueEnabled: () => Promise<void>;
  refillQueue: () => Promise<void>;
  removeFromQueue: (ncmId: string) => Promise<void>;
  clearQueue: () => Promise<void>;
  setDirective: (directive: string, ttlMinutes?: number) => Promise<void>;
  clearDirective: () => Promise<void>;
  refreshTaste: () => Promise<void>;
  runTasteAnalysis: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  updateSettings: (patch: Parameters<typeof crossfadioApi.updateSettings>[0]) => Promise<void>;
  switchAccount: (ncmId: string) => Promise<void>;
  logoutAccount: () => Promise<void>;
  clearError: () => void;
}

class DualDeckHtmlAudioRuntime {
  private decks: { A: HTMLAudioElement; B: HTMLAudioElement } | null = null;
  private activeDeck: 'A' | 'B' = 'A';
  private segueAudio: HTMLAudioElement | null = null;
  private segueVoiceController: SegueVoiceGainController | null = null;
  private prefetchedNextId: string | null = null;
  private prefetchedNextUrl: string | null = null;
  private duckedDeck: HTMLAudioElement | null = null;
  private trackChanges = 0;
  segueRequest: SegueRequest | null = null;
  private crossfading = false;
  private volume = 0.85;
  private muted = false;

  constructor(private readonly hooks: {
    onProgress: (positionSec: number, durationSec: number) => void;
    onEnded: () => void;
    onCrossfadeTriggered: () => void;
    onError: (msg: string) => void;
  }) {}

  ensureInit(): { A: HTMLAudioElement; B: HTMLAudioElement } | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (this.decks) return this.decks;

    const createDeck = (): HTMLAudioElement => {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.volume = this.muted ? 0 : this.volume;
      return audio;
    };

    const deckA = createDeck();
    const deckB = createDeck();
    this.decks = { A: deckA, B: deckB };

    const onTimeUpdate = (deckId: 'A' | 'B'): void => {
      if (deckId !== this.activeDeck) return;
      const el = this.getActiveEl();
      if (!el) return;
      const pos = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      const dur = Number.isFinite(el.duration) ? el.duration : 0;
      this.hooks.onProgress(pos, dur);
    };

    const onEnded = (deckId: 'A' | 'B'): void => {
      if (deckId !== this.activeDeck || this.crossfading) return;
      this.hooks.onEnded();
    };

    const onError = (deckId: 'A' | 'B'): void => {
      if (deckId !== this.activeDeck) return;
      this.hooks.onError('当前曲目音频流加载失败，尝试切换下一首');
    };

    deckA.addEventListener('timeupdate', () => onTimeUpdate('A'));
    deckB.addEventListener('timeupdate', () => onTimeUpdate('B'));
    deckA.addEventListener('ended', () => onEnded('A'));
    deckB.addEventListener('ended', () => onEnded('B'));
    deckA.addEventListener('error', () => onError('A'));
    deckB.addEventListener('error', () => onError('B'));

    return this.decks;
  }

  getActiveEl(): HTMLAudioElement | null {
    return this.decks ? this.decks[this.activeDeck] : null;
  }

  getInactiveEl(): HTMLAudioElement | null {
    return this.decks ? this.decks[this.activeDeck === 'A' ? 'B' : 'A'] : null;
  }

  setVolume(vol: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1, vol));
    this.muted = muted;
    const effective = muted ? 0 : this.volume;
    if (this.decks) {
      this.decks.A.volume = effective;
      this.decks.B.volume = effective;
    }
    if (this.segueAudio) {
      this.segueAudio.volume = muted ? 0 : Math.min(1, this.volume * 1.1);
    }
  }

  async playSrc(url: string): Promise<void> {
    const decks = this.ensureInit();
    if (!decks) return;
    this.stopSegueAudio();
    this.crossfading = false;
    const current = this.getActiveEl();
    const other = this.getInactiveEl();
    if (other) {
      other.pause();
      other.src = '';
    }
    if (!current) return;
    current.volume = this.muted ? 0 : this.volume;
    current.src = url;
    await current.play();
  }

  async crossfadeToSrc(url: string, durationSec = 5): Promise<void> {
    const decks = this.ensureInit();
    if (!decks) return;
    if (this.crossfading) return;
    this.crossfading = true;

    const outgoing = this.getActiveEl();
    const incomingDeck: 'A' | 'B' = this.activeDeck === 'A' ? 'B' : 'A';
    const incoming = decks[incomingDeck];
    if (!outgoing || !incoming) {
      this.crossfading = false;
      return;
    }

    incoming.src = url;
    incoming.volume = 0;
    try {
      await incoming.play();
    } catch {
      this.crossfading = false;
      return;
    }

    this.activeDeck = incomingDeck;
    this.hooks.onCrossfadeTriggered();

    const targetVol = this.muted ? 0 : this.volume;
    const steps = 20;
    const intervalMs = Math.max(50, Math.round((durationSec * 1000) / steps));
    let step = 0;

    const timer = setInterval(() => {
      step += 1;
      const ratio = Math.min(1, step / steps);
      // Equal-power feel via cosine/sine approximation
      const fadeInGain = Math.sin((ratio * Math.PI) / 2);
      const fadeOutGain = Math.cos((ratio * Math.PI) / 2);
      incoming.volume = targetVol * fadeInGain;
      outgoing.volume = targetVol * fadeOutGain;

      if (ratio >= 1) {
        clearInterval(timer);
        outgoing.pause();
        outgoing.src = '';
        incoming.volume = targetVol;
        this.crossfading = false;
      }
    }, intervalMs);
  }

  pause(): void {
    this.getActiveEl()?.pause();
    this.segueAudio?.pause();
  }

  async resume(): Promise<void> {
    await this.getActiveEl()?.play();
  }

  seek(sec: number): void {
    const el = this.getActiveEl();
    if (el && Number.isFinite(sec)) {
      el.currentTime = Math.max(0, sec);
    }
  }

  async playSegueVoice(url: string): Promise<void> {
    if (typeof Audio === 'undefined') return;
    this.stopSegueAudio();
    const segueEl = new Audio(url);
    segueEl.crossOrigin = 'anonymous';
    this.segueAudio = segueEl;

    // Duck foreground track while DJ speaks
    const active = this.getActiveEl();
    const restoreVolume = (): void => {
      if (this.segueAudio === segueEl) this.restoreDuckedVolume();
    };
    if (active && !this.muted) {
      this.duckedDeck = active;
      active.volume = Math.max(0.08, this.volume * 0.25);
    }

    this.segueVoiceController = createBrowserSegueVoiceGainController(window);
    await this.segueVoiceController.prepare(segueEl).catch(() => {});
    // A manual track change can cancel this cue while Web Audio is being prepared.
    if (this.segueAudio !== segueEl) return;

    segueEl.volume = this.muted ? 0 : this.volume;
    segueEl.addEventListener('ended', restoreVolume, { once: true });
    segueEl.addEventListener('error', restoreVolume, { once: true });
    try {
      await segueEl.play();
    } catch {
      restoreVolume();
    }
  }

  private restoreDuckedVolume(): void {
    if (this.duckedDeck) this.duckedDeck.volume = this.muted ? 0 : this.volume;
    this.duckedDeck = null;
  }

  stopSegueAudio(): void {
    this.restoreDuckedVolume();
    if (this.segueAudio) {
      this.segueVoiceController?.release(this.segueAudio);
      this.segueAudio.pause();
      this.segueAudio.src = '';
      this.segueAudio = null;
    }
    void this.segueVoiceController?.dispose();
    this.segueVoiceController = null;
  }

  setPrefetchedNext(id: string | null, url: string | null): void {
    this.prefetchedNextId = id;
    this.prefetchedNextUrl = url;
  }

  getPrefetchedUrlFor(id: string): string | null {
    return this.prefetchedNextId === id ? this.prefetchedNextUrl : null;
  }

  get isChangingTrack(): boolean {
    return this.trackChanges > 0;
  }

  beginTrackChange(): () => void {
    this.trackChanges += 1;
    return () => { this.trackChanges -= 1; };
  }

  cancelSegue(): void {
    this.segueRequest = null;
    this.stopSegueAudio();
  }

  isSeguePlaying(): boolean {
    return Boolean(this.segueAudio && !this.segueAudio.paused && !this.segueAudio.ended);
  }

  destroy(): void {
    this.stopSegueAudio();
    if (this.decks) {
      this.decks.A.pause();
      this.decks.B.pause();
      this.decks.A.src = '';
      this.decks.B.src = '';
      this.decks = null;
    }
  }
}

let audioRuntime: DualDeckHtmlAudioRuntime | null = null;
let runtimeRefCount = 0;
let stopSseCleanup: (() => void) | null = null;

function clearSegue(): void {
  audioRuntime?.cancelSegue();
  useCrossfadioRadioStore.setState({ activeSegue: null });
}

function beginTrackChange(): () => void {
  const finish = getAudioRuntime().beginTrackChange();
  clearSegue();
  return finish;
}

function matchesSeguePair(
  state: Pick<CrossfadioRadioStore, 'nowPlaying' | 'queue' | 'currentIndex'>,
  pair: SeguePair
): boolean {
  return state.nowPlaying?.ncmId === pair.fromTrackId
    && state.queue[state.currentIndex + 1]?.ncmId === pair.toTrackId;
}

function getAudioRuntime(): DualDeckHtmlAudioRuntime {
  if (!audioRuntime) {
    audioRuntime = new DualDeckHtmlAudioRuntime({
      onProgress: (positionSec, durationSec) => {
        const state = useCrossfadioRadioStore.getState();
        const activeLyricIndex = getActiveLyricIndex(state.syncedLyrics, positionSec);
        useCrossfadioRadioStore.setState({ positionSec, durationSec, activeLyricIndex });
        void handlePlaybackMilestones(positionSec, durationSec);
      },
      onEnded: () => {
        void useCrossfadioRadioStore.getState().playNext('complete');
      },
      onCrossfadeTriggered: () => {
        const state = useCrossfadioRadioStore.getState();
        const previousTrack = state.nowPlaying;
        const nextIdx = state.currentIndex + 1;
        const nextTrack = state.queue[nextIdx] ?? null;

        if (previousTrack) {
          void crossfadioApi.sendFeedback({
            action: 'complete',
            track: {
              ncmId: previousTrack.ncmId,
              name: previousTrack.name,
              artists: previousTrack.artists,
              durationMs: previousTrack.durationMs
            },
            playedSec: state.durationSec || state.positionSec
          }).catch(() => {});
        }

        if (nextTrack) {
          const remainingQueue = state.queue.slice(nextIdx);
          audioRuntime?.setPrefetchedNext(null, null);
          if (audioRuntime) audioRuntime.segueRequest = null;
          const segue = state.activeSegue;
          const completedSegue = segue?.ready
            && segue.fromTrackId === previousTrack?.ncmId
            && segue.toTrackId === nextTrack.ncmId;
          useCrossfadioRadioStore.setState({
            queue: remainingQueue,
            currentIndex: 0,
            nowPlaying: nextTrack,
            positionSec: 0,
            activeSegue: completedSegue ? segue : null
          });
          void crossfadioApi.reorderQueue(remainingQueue, 0)
            .then((r) => {
              useCrossfadioRadioStore.setState({ revision: r.revision });
            })
            .catch(() => {})
            .finally(() => {
              void crossfadioApi.syncRadioState({ nowPlaying: nextTrack, isPlaying: true, positionSec: 0 }).catch(() => {});
            });
          void loadTrackLyrics(nextTrack.ncmId);
        }
      },
      onError: (msg) => {
        useCrossfadioRadioStore.setState({ errorMessage: msg });
      }
    });
  }
  return audioRuntime;
}

async function loadTrackLyrics(ncmId: string): Promise<void> {
  try {
    const res = await crossfadioApi.getTrackLyric(ncmId);
    const parsed = parseSyncedLyrics(res.lyric?.lyric ?? '');
    useCrossfadioRadioStore.setState({ syncedLyrics: parsed, activeLyricIndex: -1 });
  } catch {
    useCrossfadioRadioStore.setState({ syncedLyrics: [], activeLyricIndex: -1 });
  }
}

function refillKey(state: CrossfadioRadioStore): string {
  const directive = state.activeDirective;
  return JSON.stringify([
    state.session?.activeNcmId,
    state.nowPlaying?.ncmId,
    directive && Date.parse(directive.expiresAt) > Date.now() ? directive : null
  ]);
}

async function handlePlaybackMilestones(positionSec: number, durationSec: number): Promise<void> {
  if (durationSec <= 0) return;
  const state = useCrossfadioRadioStore.getState();
  const current = state.nowPlaying;
  const next = state.queue[state.currentIndex + 1] ?? null;
  if (!current) return;

  const runtime = getAudioRuntime();
  if (runtime.isChangingTrack) return;
  if (
    state.activeSegue?.ready &&
    state.activeSegue.toTrackId === current.ncmId &&
    positionSec >= 15 &&
    !runtime.isSeguePlaying()
  ) {
    useCrossfadioRadioStore.setState({ activeSegue: null });
  }

  const decision = getPrefetchDecision(positionSec, durationSec);

  // Auto-refill when remaining queue drops <= 2
  const remainingUpcoming = Math.max(0, state.queue.length - state.currentIndex - 1);
  const cooldown = state.autoRefillCooldown;
  const retryBlocked = cooldown && cooldown.until > Date.now() && cooldown.key === refillKey(state);
  if (remainingUpcoming <= 2 && !state.djBusy && state.authenticated && !retryBlocked) {
    void state.refillQueue();
  }

  if (!next) return;

  // Trigger AI DJ Segue generation ahead of crossfade
  const pair = { fromTrackId: current.ncmId, toTrackId: next.ncmId };
  const request = runtime.segueRequest;
  if (state.segueEnabled && decision.shouldTriggerSegue && (!request || !matchesSeguePair(state, request))) {
    const clientRequestId = globalThis.crypto?.randomUUID?.()
      ?? `segue-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // A persistent SSE event can arrive before the POST response.
    runtime.segueRequest = { ...pair, clientRequestId, requestId: null, settled: false };
    void crossfadioApi.triggerSegue({
      clientRequestId,
      from: {
        id: current.ncmId,
        name: current.name ?? current.ncmId,
        artist: (current.artists ?? []).join(' / ')
      },
      to: {
        id: next.ncmId,
        name: next.name ?? next.ncmId,
        artist: (next.artists ?? []).join(' / ')
      }
    }).catch(() => {});
  }

  // Play segue TTS audio cleanly if ready & timing window opened
  const segue = state.activeSegue;
  if (
    state.segueEnabled &&
    segue?.ready &&
    segue.audioUrl &&
    !segue.startedPlayback &&
    segue.requestId === runtime.segueRequest?.requestId &&
    segue.fromTrackId === pair.fromTrackId &&
    segue.toTrackId === pair.toTrackId &&
    shouldStartSegueAudio({
      trackDurationSec: durationSec,
      crossfadeSec: DEFAULT_CROSSFADE_SEC,
      positionSec,
      speechDurationSec: segue.speechDurationSec
    })
  ) {
    useCrossfadioRadioStore.setState({ activeSegue: { ...segue, startedPlayback: true } });
    void runtime.playSegueVoice(segue.audioUrl);
  }

  // Prefetch next track URL
  if (decision.shouldPrefetchNext && !runtime.getPrefetchedUrlFor(next.ncmId)) {
    runtime.setPrefetchedNext(next.ncmId, 'fetching');
    try {
      const res = await crossfadioApi.getTrackUrl(next.ncmId);
      runtime.setPrefetchedNext(next.ncmId, res.url);
    } catch {
      runtime.setPrefetchedNext(null, null);
    }
  }

  // Begin crossfade at crossfade lead window
  if (
    decision.shouldStartCrossfade &&
    !runtime.isChangingTrack &&
    matchesSeguePair(useCrossfadioRadioStore.getState(), pair)
  ) {
    const prefetched = runtime.getPrefetchedUrlFor(next.ncmId);
    if (prefetched && prefetched !== 'fetching') {
      void runtime.crossfadeToSrc(prefetched);
    }
  }
}

export const useCrossfadioRadioStore = create<CrossfadioRadioStore>((set, get) => ({
  initialized: false,
  sseConnected: false,
  authenticated: false,
  session: null,
  nowPlaying: null,
  queue: [],
  currentIndex: 0,
  revision: 0,
  isPlaying: false,
  positionSec: 0,
  durationSec: 0,
  volume: 0.85,
  muted: false,
  segueEnabled: true,
  activeSegue: null,
  syncedLyrics: [],
  activeLyricIndex: -1,
  activeDirective: null,
  tasteSummary: null,
  tasteDetails: null,
  settings: null,
  djBusy: false,
  autoRefillCooldown: null,
  djProgressText: null,
  errorMessage: null,
  likedIds: {},

  initRuntime() {
    runtimeRefCount += 1;
    getAudioRuntime();

    if (!stopSseCleanup) {
      void get().refreshState();
      stopSseCleanup = connectCrossfadioSse((eventType, payload) => {
        if (eventType === 'hello' || eventType === 'radio.state') {
          const snap = (payload.state ?? payload) as RadioSnapshotDto;
          applySnapshotToStore(set, snap);
          return;
        }
        if (eventType === 'ncm.session') {
          const session = payload.session as LocalSessionDto | undefined;
          if (session) {
            if (session.activeNcmId !== get().session?.activeNcmId) clearSegue();
            set({ session, authenticated: session.hasCookie });
          }
          return;
        }
        if (eventType === 'dj.pick-next.progress') {
          const stage = typeof payload.stage === 'string' ? payload.stage : '';
          const stageLabel =
            stage === 'recall' ? '正在召回候选曲目…'
              : stage === 'filtering' ? '正在筛选可播与偏好匹配曲目…'
                : stage === 'balancing' ? '正在编排节奏与多样性…'
                  : '正在敲定最终曲目…';
          set({ djBusy: true, djProgressText: stageLabel });
          return;
        }
        if (eventType === 'dj.pick-next.appended') {
          set({ djBusy: false, djProgressText: null, errorMessage: null });
          void get().refreshState();
          return;
        }
        if (eventType === 'dj.pick-next.done') {
          const added = payload.added !== false;
          const reason = typeof payload.reason === 'string' ? payload.reason : '';
          const empty = reason === 'empty_pool' || reason === 'no-candidates';
          const errorMessage = added || reason === 'aborted'
            ? null
            : empty
              ? get().activeDirective ? '暂未找到符合当前主题的曲目，可重试或调整主题' : '当前候选池暂无符合条件的可播曲目'
              : reason === 'timeout'
                ? 'AI 选歌超时，请稍后重试'
                : 'AI 选歌暂时失败，请稍后重试';
          set({
            djBusy: false, djProgressText: null, errorMessage,
            autoRefillCooldown: !added && empty ? { key: refillKey(get()), until: Date.now() + 60_000 } : null
          });
          void get().refreshState();
          return;
        }
        if (eventType === 'segue.delta' || eventType === 'segue.tts-ready' || eventType === 'segue.degraded') {
          const state = get();
          const runtime = audioRuntime;
          const request = runtime?.segueRequest;
          const requestId = payload.requestId;
          if (
            !state.segueEnabled ||
            runtime?.isChangingTrack ||
            !request ||
            request.settled ||
            request.clientRequestId !== payload.clientRequestId ||
            typeof requestId !== 'string' ||
            (request.requestId !== null && request.requestId !== requestId) ||
            !matchesSeguePair(state, request)
          ) return;

          request.requestId = requestId;
          const prevSegue = state.activeSegue?.requestId === requestId ? state.activeSegue : null;
          if (eventType === 'segue.degraded') {
            request.settled = true;
            if (prevSegue) set({ activeSegue: null });
            return;
          }

          const ready = eventType === 'segue.tts-ready';
          request.settled = ready;
          const segueObj = payload.segue as { say?: string } | undefined;
          const say = ready ? segueObj?.say : payload.say;
          set({
            activeSegue: {
              requestId,
              say: typeof say === 'string' ? say : prevSegue?.say ?? '',
              audioUrl: ready && typeof payload.audioUrl === 'string' ? payload.audioUrl : null,
              speechDurationSec: typeof payload.speechDurationSec === 'number' ? payload.speechDurationSec : 6,
              fromTrackId: request.fromTrackId,
              toTrackId: request.toTrackId,
              startedPlayback: false,
              ready
            }
          });
          return;
        }
        if (eventType === 'radio.command') {
          const cmd = payload.command;
          if (cmd === 'play_track' && payload.track) {
            void get().playTrack(payload.track as QueueTrackDto);
          } else if (cmd === 'play') {
            set({ isPlaying: true });
            void getAudioRuntime().resume().catch(() => {});
          } else if (cmd === 'pause') {
            getAudioRuntime().pause();
            set({ isPlaying: false });
          } else if (cmd === 'next') {
            const finish = beginTrackChange();
            void get().refreshState().then(async () => {
              const current = get().nowPlaying;
              if (current) await get().playTrack(current, get().currentIndex);
            }).finally(finish);
          } else if (cmd === 'queue_updated') {
            void get().refreshState();
          }
        }
      });
      set({ sseConnected: true, initialized: true });
    }

    return () => {
      runtimeRefCount = Math.max(0, runtimeRefCount - 1);
      if (runtimeRefCount === 0) {
        stopSseCleanup?.();
        stopSseCleanup = null;
        audioRuntime?.destroy();
        audioRuntime = null;
        set({ sseConnected: false, activeSegue: null });
      }
    };
  },

  async refreshState() {
    try {
      const snap = await crossfadioApi.getRadioState();
      applySnapshotToStore(set, snap);
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : '加载电台状态失败' });
    }
  },

  async playTrack(track, indexInQueue) {
    const finish = beginTrackChange();
    try {
      const urlRes = await crossfadioApi.getTrackUrl(track.ncmId);
      const runtime = getAudioRuntime();
      runtime.setPrefetchedNext(null, null);
      runtime.setVolume(get().volume, get().muted);
      await runtime.playSrc(urlRes.url);
      const currentState = get();
      const matchedIdx = indexInQueue !== undefined
        ? indexInQueue
        : currentState.queue.findIndex((t) => t.ncmId === track.ncmId);
      if (matchedIdx >= 0 && matchedIdx < currentState.queue.length && matchedIdx !== currentState.currentIndex) {
        await crossfadioApi.reorderQueue(currentState.queue, matchedIdx)
          .then((r) => set({ revision: r.revision }))
          .catch(() => {});
      }
      const idx = matchedIdx >= 0 ? matchedIdx : currentState.currentIndex;
      set({
        nowPlaying: track,
        currentIndex: idx,
        isPlaying: true,
        positionSec: 0,
        errorMessage: null
      });
      void crossfadioApi.syncRadioState({ nowPlaying: track, isPlaying: true, positionSec: 0 }).catch(() => {});
      void loadTrackLyrics(track.ncmId);
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : '播放失败，请检查曲目版权或网络' });
    } finally {
      finish();
    }
  },

  async togglePlayPause() {
    const state = get();
    const runtime = getAudioRuntime();
    if (state.isPlaying) {
      runtime.pause();
      set({ isPlaying: false });
      void crossfadioApi.syncRadioState({ isPlaying: false }).catch(() => {});
      return;
    }

    const activeEl = runtime.getActiveEl();
    if (activeEl?.src) {
      try {
        await runtime.resume();
        set({ isPlaying: true, errorMessage: null });
        void crossfadioApi.syncRadioState({ isPlaying: true }).catch(() => {});
        return;
      } catch {
        // fall through to reloading track URL
      }
    }

    const target = state.nowPlaying ?? state.queue[state.currentIndex] ?? state.queue[0];
    if (target) {
      await get().playTrack(target, target === state.queue[0] ? 0 : state.currentIndex);
    } else if (state.authenticated) {
      await get().refillQueue();
    }
  },

  async playNext(reason = 'skip') {
    const finish = beginTrackChange();
    try {
      const state = get();
      const current = state.nowPlaying;
      if (current) {
        void crossfadioApi.sendFeedback({
          action: reason,
          track: {
            ncmId: current.ncmId,
            name: current.name,
            artists: current.artists,
            durationMs: current.durationMs
          },
          playedSec: state.positionSec
        }).catch(() => {});
      }

      const nextIdx = state.currentIndex + 1;
      const nextTrack = state.queue[nextIdx];
      if (nextTrack) {
        const remainingQueue = state.queue.slice(nextIdx);
        set({ queue: remainingQueue, currentIndex: 0 });
        await crossfadioApi.reorderQueue(remainingQueue, 0)
          .then((r) => set({ revision: r.revision }))
          .catch(() => {});
        await get().playTrack(nextTrack, 0);
        return;
      }

      if (state.authenticated) {
        await get().refillQueue();
        const updated = get();
        const candidate = updated.queue[updated.currentIndex + 1] ?? updated.queue[0];
        if (candidate) {
          await get().playTrack(candidate);
        }
      }
    } finally {
      finish();
    }
  },

  seekTo(sec) {
    getAudioRuntime().seek(sec);
    set({ positionSec: sec });
  },

  setVolume(vol) {
    const clamped = Math.max(0, Math.min(1, vol));
    set({ volume: clamped, muted: clamped === 0 });
    getAudioRuntime().setVolume(clamped, clamped === 0);
  },

  toggleMute() {
    const nextMuted = !get().muted;
    set({ muted: nextMuted });
    getAudioRuntime().setVolume(get().volume, nextMuted);
  },

  async toggleLikeCurrent() {
    const current = get().nowPlaying;
    if (!current) return;
    const wasLiked = Boolean(get().likedIds[current.ncmId]);
    await crossfadioApi.sendFeedback({
      action: wasLiked ? 'unlike' : 'like',
      track: { ncmId: current.ncmId, name: current.name, artists: current.artists }
    });
    set((prev) => ({
      likedIds: { ...prev.likedIds, [current.ncmId]: !wasLiked }
    }));
  },

  async dislikeCurrent() {
    const current = get().nowPlaying;
    if (!current) return;
    await crossfadioApi.sendFeedback({
      action: 'dislike',
      track: { ncmId: current.ncmId, name: current.name, artists: current.artists },
      playedSec: get().positionSec
    });
    await get().playNext('dislike');
  },

  async toggleSegueEnabled() {
    const next = !get().segueEnabled;
    if (!next) clearSegue();
    set({ segueEnabled: next });
    await crossfadioApi.syncRadioState({ segueEnabled: next });
  },

  async refillQueue() {
    if (get().djBusy) return;
    set({ djBusy: true, djProgressText: 'AI DJ 正在挑选下一首…' });
    try {
      await crossfadioApi.triggerDjNext();
    } catch (err) {
      set({
        djBusy: false,
        djProgressText: null,
        errorMessage: err instanceof Error ? err.message : '补歌失败'
      });
    }
  },

  async removeFromQueue(ncmId) {
    const res = await crossfadioApi.removeQueueTrack(ncmId);
    applySnapshotToStore(set, res.state);
  },

  async clearQueue() {
    const res = await crossfadioApi.clearQueue();
    applySnapshotToStore(set, res.state);
  },

  async setDirective(directive, ttlMinutes) {
    const res = await crossfadioApi.setDirective(directive, ttlMinutes);
    set({ activeDirective: res.directive });
  },

  async clearDirective() {
    await crossfadioApi.clearDirective();
    set({ activeDirective: null });
  },

  async refreshTaste() {
    try {
      const details = await crossfadioApi.getTasteProfile();
      set({
        tasteDetails: details,
        tasteSummary: details.tasteProfile?.summary ?? get().tasteSummary
      });
    } catch {
      // ignore if unauthenticated
    }
  },

  async runTasteAnalysis() {
    set({ djBusy: true, djProgressText: '正在深度分析你的红心歌单品味…' });
    try {
      const res = await crossfadioApi.runTasteAnalysis();
      if (res.summary) {
        set({ tasteSummary: res.summary });
      }
      await get().refreshTaste();
    } finally {
      set({ djBusy: false, djProgressText: null });
    }
  },

  async refreshSettings() {
    try {
      const res = await crossfadioApi.getSettings();
      set({ settings: res.settings });
    } catch {
      // ignore if unauthenticated
    }
  },

  async updateSettings(patch) {
    const res = await crossfadioApi.updateSettings(patch);
    set({ settings: res.settings });
  },

  async switchAccount(ncmId) {
    const session = await crossfadioApi.switchAccount(ncmId);
    audioRuntime?.cancelSegue();
    set({ session, authenticated: session.hasCookie, nowPlaying: null, activeSegue: null });
    await get().refreshState();
  },

  async logoutAccount() {
    const session = await crossfadioApi.logout();
    audioRuntime?.cancelSegue();
    getAudioRuntime().pause();
    set({
      session,
      authenticated: session.hasCookie,
      nowPlaying: null,
      queue: [],
      isPlaying: false,
      activeSegue: null
    });
    await get().refreshState();
  },

  clearError() {
    set({ errorMessage: null });
  }
}));

function applySnapshotToStore(
  set: (partial: Partial<CrossfadioRadioStore>) => void,
  snap: RadioSnapshotDto
): void {
  const state = useCrossfadioRadioStore.getState();
  const nowPlaying = snap.nowPlaying ?? snap.queue[snap.currentIndex] ?? null;
  const request = audioRuntime?.segueRequest;
  const accountChanged = (state.session?.activeNcmId ?? null) !== snap.session?.activeNcmId;
  const pairChanged = request && !matchesSeguePair({
    nowPlaying, queue: snap.queue, currentIndex: snap.currentIndex
  }, request);
  const clearDisplayedSegue = accountChanged || !snap.segueEnabled
    || (pairChanged && request.requestId === state.activeSegue?.requestId);
  if (accountChanged || !snap.segueEnabled || pairChanged) audioRuntime?.cancelSegue();
  set({
    ...(clearDisplayedSegue ? { activeSegue: null } : {}),
    authenticated: snap.authenticated,
    session: snap.session,
    queue: snap.queue,
    currentIndex: snap.currentIndex,
    revision: snap.revision,
    nowPlaying,
    segueEnabled: snap.segueEnabled,
    activeDirective: snap.activeDirective,
    tasteSummary: snap.tasteSummary
  });
}
