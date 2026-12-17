// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { crossfadioApi } from '../src/client/api';
import { connectCrossfadioSse } from '../src/client/sse';
import { useCrossfadioRadioStore as store } from '../src/client/store/radio-store';

vi.mock('../src/client/sse', () => ({ connectCrossfadioSse: vi.fn(() => () => {}) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store.setState(store.getInitialState());
});

it('pauses automatic retries after an empty pool, but permits manual and new-theme refills', async () => {
  const decks: EventTarget[] = [];
  vi.stubGlobal('Audio', class extends EventTarget {
    currentTime = 1;
    duration = 240;
    constructor() { super(); decks.push(this); }
    async play() {}
    pause() {}
  });
  vi.spyOn(crossfadioApi, 'getTrackUrl').mockResolvedValue({ ok: true, ncmId: '1', url: '', br: 0, size: 0 });
  vi.spyOn(crossfadioApi, 'getTrackLyric').mockResolvedValue({ ok: true, ncmId: '1', lyric: null });
  vi.spyOn(crossfadioApi, 'syncRadioState').mockResolvedValue({} as never);
  const trigger = vi.spyOn(crossfadioApi, 'triggerDjNext').mockResolvedValue({ ok: true, running: true });
  const track = { ncmId: '1' };
  store.setState({
    authenticated: true, queue: [track], refreshState: async () => {},
    activeDirective: { text: 'City Pop', expiresAt: new Date(Date.now() + 3600_000).toISOString() }
  });
  const dispose = store.getState().initRuntime();
  try {
    const emit = vi.mocked(connectCrossfadioSse).mock.calls[0][0];
    await store.getState().playTrack(track);
    emit('dj.pick-next.done', { added: false, reason: 'empty_pool' });
    expect(store.getState().errorMessage).toContain('主题');
    decks[0].dispatchEvent(new Event('timeupdate'));
    expect(trigger).not.toHaveBeenCalled();
    await store.getState().refillQueue();
    expect(trigger).toHaveBeenCalledTimes(1);
    emit('dj.pick-next.done', { added: false, reason: 'empty_pool' });
    store.setState({ activeDirective: null });
    decks[0].dispatchEvent(new Event('timeupdate'));
    expect(trigger).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
  }
});
