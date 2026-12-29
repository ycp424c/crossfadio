// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { QueueTrackDto, RadioSnapshotDto } from '../src/client/api';
import { useCrossfadioRadioStore as store } from '../src/client/store/radio-store';

const tracks: QueueTrackDto[] = ['A', 'B', 'C', 'D'].map((ncmId) => ({
  ncmId,
  name: `Synthetic Track ${ncmId}`,
  durationMs: 100_000
}));
const [trackA, trackB, trackC, trackD] = tracks;
const trackUrl = (ncmId: string): string => `https://audio.test/track-${ncmId}.wav`;
const cueUrl = (pair: string): string => `https://audio.test/cue-${pair}.wav`;

class TestAudio extends EventTarget {
  static instances: TestAudio[] = [];
  static playedSources: string[] = [];
  duration = 100;
  currentTime = 0;
  volume = 1;
  paused = true;
  ended = false;
  src: string;

  constructor(src = '') {
    super();
    this.src = src;
    TestAudio.instances.push(this);
  }

  async play(): Promise<void> {
    this.paused = false;
    TestAudio.playedSources.push(this.src);
  }

  pause(): void {
    this.paused = true;
  }
}

class TestEventSource extends EventTarget {
  static latest: TestEventSource | undefined;

  constructor() {
    super();
    TestEventSource.latest = this;
  }

  close(): void {}
}

type Trigger = {
  clientRequestId?: string;
  from: { id: string };
  to: { id: string };
};

type CapturedTrigger = Trigger & {
  requestId: string;
  acknowledge(): void;
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

function holdResponse() {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  return { response, respond };
}

function emit(type: string, payload: unknown): void {
  TestEventSource.latest?.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
}

function cuePayload(request: CapturedTrigger) {
  const pair = request.from.id + request.to.id;
  const say = `Synthetic cue ${request.from.id} → ${request.to.id}`;
  return {
    requestId: request.requestId,
    clientRequestId: request.clientRequestId ?? null,
    say,
    segue: { say },
    audioUrl: cueUrl(pair),
    speechDurationSec: 10
  };
}

async function progress(deck: TestAudio, seconds: number): Promise<void> {
  deck.currentTime = seconds;
  deck.dispatchEvent(new Event('timeupdate'));
  await vi.advanceTimersByTimeAsync(0);
}

function currentTrack(): QueueTrackDto | null {
  const state = store.getState();
  return state.queue[state.currentIndex] ?? null;
}

function playedCue(pair: string): string[] {
  return TestAudio.playedSources.filter((src) => src === cueUrl(pair));
}

function setupRadio() {
  const triggers: CapturedTrigger[] = [];
  const heldRequests = new Map<string, ReturnType<typeof holdResponse>>();
  const snapshot: RadioSnapshotDto = {
    authenticated: true,
    session: { ok: true, hasCookie: true, activeNcmId: 'synthetic-listener', profile: null, accounts: [] },
    nowPlaying: trackA,
    queue: tracks,
    currentIndex: 0,
    revision: 1,
    isPlaying: false,
    positionSec: 0,
    durationSec: 100,
    segueEnabled: true,
    activeDirective: null,
    recentSegues: [],
    tasteSummary: null,
    exclusionsCount: 0
  };

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const route = url.replace('/api/crossfadio', '');
    if (route === '/radio/state') {
      if (init?.method === 'POST') Object.assign(snapshot, JSON.parse(String(init.body)));
      return json({ ok: true, ...snapshot });
    }
    if (route === '/queue/reorder') {
      const { queue, currentIndex } = JSON.parse(String(init?.body));
      Object.assign(snapshot, { queue, currentIndex, revision: snapshot.revision + 1 });
      return heldRequests.get(route)?.response ?? json({ ok: true, queue, currentIndex, revision: snapshot.revision });
    }
    if (route === '/segue/trigger') {
      const request: Trigger = JSON.parse(String(init?.body));
      const requestId = `server-${triggers.length + 1}`;
      const held = holdResponse();
      const acknowledge = () => held.respond(json({ ok: true, requestId, clientRequestId: request.clientRequestId ?? null }));
      triggers.push({ ...request, requestId, acknowledge });
      return held.response;
    }
    const trackId = route.match(/^\/tracks\/([^/]+)\/url$/)?.[1];
    if (trackId) {
      return heldRequests.get(route)?.response ?? json({ ok: true, url: trackUrl(trackId) });
    }
    if (route.endsWith('/lyric')) return json({ ok: true, lyric: null });
    if (route === '/dj/feedback' || route === '/dj/next') return json({ ok: true });
    throw new Error(`Unexpected test request ${url}`);
  }));

  const dispose = store.getState().initRuntime();
  return { dispose, triggers, heldRequests, snapshot };
}

let radio: ReturnType<typeof setupRadio>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Audio', TestAudio);
  vi.stubGlobal('EventSource', TestEventSource);
  radio = setupRadio();
});

afterEach(() => {
  for (const request of radio.triggers) request.acknowledge();
  radio.dispose();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  TestAudio.instances = [];
  TestAudio.playedSources = [];
  TestEventSource.latest = undefined;
  store.setState(store.getInitialState());
});

async function startAToB(): Promise<TestAudio> {
  await store.getState().playTrack(trackA, 0);
  const deck = TestAudio.instances[0];
  await progress(deck, 76);
  expect(radio.triggers).toHaveLength(1);
  expect(radio.triggers[0]).toMatchObject({ from: { id: 'A' }, to: { id: 'B' } });
  return deck;
}

it('plays A→B once when its SSE arrives before the POST acknowledgment and retains its caption through crossfade', async () => {
  const deckA = await startAToB();
  const request = radio.triggers[0];
  const payload = cuePayload(request);

  emit('segue.delta', payload);
  emit('segue.tts-ready', payload);
  await progress(deckA, 90);
  expect(store.getState().activeSegue?.say).toBe(payload.say);
  expect(playedCue('AB')).toHaveLength(1);

  request.acknowledge();
  emit('segue.tts-ready', payload);
  await progress(deckA, 92);
  expect(TestAudio.playedSources).toContain(trackUrl('B'));
  expect(playedCue('AB')).toHaveLength(1);
  expect(store.getState().nowPlaying).toEqual(trackB);
  expect(currentTrack()).toEqual(trackB);
  expect(store.getState().activeSegue?.say).toBe(payload.say);
  expect(request.clientRequestId).toEqual(expect.any(String));
});

it('ignores delayed A→B audio after selecting C and accepts only the new C→D events', async () => {
  const deck = await startAToB();
  const oldRequest = radio.triggers[0];
  oldRequest.acknowledge();

  await store.getState().playTrack(trackC, 2);
  const volume = deck.volume;
  emit('segue.tts-ready', cuePayload(oldRequest));
  expect.soft(store.getState().activeSegue).toBeNull();

  await progress(deck, 76);
  expect(radio.triggers).toHaveLength(2);
  const newRequest = radio.triggers[1];
  expect(newRequest).toMatchObject({ from: { id: 'C' }, to: { id: 'D' } });
  const newCue = cuePayload(newRequest);
  emit('segue.delta', newCue);
  emit('segue.delta', cuePayload(oldRequest));
  emit('segue.tts-ready', cuePayload(oldRequest));
  expect.soft(store.getState().activeSegue?.say).toBe(newCue.say);

  await progress(deck, 90);
  expect.soft(playedCue('AB')).toHaveLength(0);
  expect.soft(deck.volume).toBe(volume);
  expect(deck.paused).toBe(false);
  expect(currentTrack()).toEqual(trackC);
  expect(store.getState().nowPlaying).toEqual(trackC);

  emit('segue.tts-ready', newCue);
  await progress(deck, 90);
  expect(playedCue('CD')).toHaveLength(1);
  expect(store.getState().activeSegue?.say).toBe(newCue.say);
  expect(currentTrack()).toEqual(trackC);
  expect(radio.triggers[1].clientRequestId).not.toBe(oldRequest.clientRequestId);
  expect(store.getState().queue).toContainEqual(trackD);
});

it('ignores the old ready while the manually selected track URL is still pending', async () => {
  const deck = await startAToB();
  const heldTrack = holdResponse();
  radio.heldRequests.set('/tracks/C/url', heldTrack);
  const selection = store.getState().playTrack(trackC, 2);
  const originalVolume = deck.volume;
  const oldCue = cuePayload(radio.triggers[0]);

  try {
    emit('segue.tts-ready', oldCue);
    await progress(deck, 90);
    expect.soft(store.getState().activeSegue).toBeNull();
    expect.soft(playedCue('AB')).toHaveLength(0);
    expect.soft(deck.volume).toBe(originalVolume);
  } finally {
    heldTrack.respond(json({ ok: true, url: trackUrl('C') }));
    await selection;
  }

  expect(currentTrack()).toEqual(trackC);
  expect(store.getState().nowPlaying).toEqual(trackC);
});

it('ignores the old cue after a queue update replaces its destination', async () => {
  const deck = await startAToB();
  const oldCue = cuePayload(radio.triggers[0]);
  const volume = deck.volume;
  emit('radio.state', { state: { ...radio.snapshot, queue: [trackA, trackD, trackC] } });

  emit('segue.delta', oldCue);
  emit('segue.tts-ready', oldCue);
  await progress(deck, 90);
  expect.soft(store.getState().activeSegue).toBeNull();
  expect.soft(playedCue('AB')).toHaveLength(0);
  expect(deck.volume).toBe(volume);
});

it('invalidates the old cue while a skip is waiting on the queue reorder', async () => {
  const deck = await startAToB();
  const heldReorder = holdResponse();
  radio.heldRequests.set('/queue/reorder', heldReorder);
  const skip = store.getState().playNext('skip');

  try {
    emit('segue.tts-ready', cuePayload(radio.triggers[0]));
    await progress(deck, 90);
    expect.soft(store.getState().activeSegue).toBeNull();
    expect.soft(playedCue('AB')).toHaveLength(0);
  } finally {
    heldReorder.respond(json({ ok: true, revision: radio.snapshot.revision }));
    await skip;
  }

  expect(currentTrack()).toEqual(trackB);
  expect(store.getState().nowPlaying).toEqual(trackB);
});

it('restores volume and stops a cue when segues are disabled during Web Audio preparation', async () => {
  const deck = await startAToB();
  const originalVolume = deck.volume;
  let finishPreparing!: () => void;
  const preparing = new Promise<void>((resolve) => { finishPreparing = resolve; });
  vi.stubGlobal('AudioContext', class {
    resume() { return preparing; }
    async close() {}
  });
  const payload = cuePayload(radio.triggers[0]);

  emit('segue.tts-ready', payload);
  await progress(deck, 90);
  expect(deck.volume).toBeLessThan(originalVolume);
  try {
    await store.getState().toggleSegueEnabled();
    expect(deck.volume).toBe(originalVolume);
  } finally {
    finishPreparing();
    await vi.advanceTimersByTimeAsync(0);
  }

  emit('segue.tts-ready', payload);
  await progress(deck, 90);
  expect(store.getState().activeSegue).toBeNull();
  expect(playedCue('AB')).toHaveLength(0);
});
