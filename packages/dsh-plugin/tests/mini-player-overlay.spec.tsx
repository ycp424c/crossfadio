// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MiniPlayerOverlay,
  OVERLAY_LAYOUT_STORAGE_KEY
} from '../src/client/slots/MiniPlayerOverlay';
import { RadioSidebarIcon } from '../src/client/slots/RadioSidebarIcon';
import { useCrossfadioRadioStore } from '../src/client/store/radio-store';

let root: Root | null = null;
let container: HTMLDivElement;
let initRuntimeMock: ReturnType<typeof vi.fn<() => () => void>>;

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
}

function pointerEvent(type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number, clientY: number): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0
  });
}

function renderOverlay(onOpenPanel = vi.fn()): ReturnType<typeof vi.fn> {
  root = createRoot(container);
  act(() => {
    root?.render(React.createElement(MiniPlayerOverlay, { onOpenPanel }));
  });
  return onOpenPanel;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setViewport(1200, 800);
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);

  initRuntimeMock = vi.fn(() => () => {});
  useCrossfadioRadioStore.setState({
    ...useCrossfadioRadioStore.getInitialState(),
    initRuntime: initRuntimeMock,
    authenticated: true,
    isPlaying: true,
    nowPlaying: {
      ncmId: '1991',
      name: '1991',
      artists: ['米津玄師']
    },
    activeSegue: null,
    togglePlayPause: vi.fn(async () => {}),
    playNext: vi.fn(async () => {}),
    toggleLikeCurrent: vi.fn(async () => {})
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container.remove();
  window.localStorage.clear();
  useCrossfadioRadioStore.setState(useCrossfadioRadioStore.getInitialState());
  vi.restoreAllMocks();
});

describe('MiniPlayerOverlay', () => {
  it('defaults to top-right positioning instead of bottom-right', () => {
    renderOverlay();
    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper.style.position).toBe('fixed');
    expect(wrapper.style.top).toBe('16px');
    expect(wrapper.style.right).toBe('18px');
    expect(wrapper.style.bottom).toBe('');
    expect(wrapper.style.left).toBe('');
  });

  it('opens the radio panel when clicking track info without dragging', () => {
    const onOpenPanel = renderOverlay();
    const openBtn = container.querySelector('button[title="打开 AI DJ 电台"]') as HTMLButtonElement;
    expect(openBtn).toBeTruthy();

    act(() => {
      openBtn.click();
    });

    expect(onOpenPanel).toHaveBeenCalledTimes(1);
  });

  it('drags past threshold, persists position, and suppresses click on release', () => {
    const onOpenPanel = renderOverlay();
    const openBtn = container.querySelector('button[title="打开 AI DJ 电台"]') as HTMLButtonElement;

    act(() => {
      openBtn.dispatchEvent(pointerEvent('pointerdown', 900, 30));
      window.dispatchEvent(pointerEvent('pointermove', 700, 150));
      window.dispatchEvent(pointerEvent('pointerup', 700, 150));
    });

    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    expect(wrapper.style.left).toBe('682px');
    expect(wrapper.style.top).toBe('136px');
    expect(wrapper.style.right).toBe('');

    const saved = JSON.parse(window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY) || '{}');
    expect(saved).toEqual({ x: 682, y: 136, collapsed: false });

    act(() => {
      openBtn.click();
    });
    expect(onOpenPanel).not.toHaveBeenCalled();
  });

  it('clamps out-of-bounds drags and clamps on viewport resize', () => {
    renderOverlay();
    const card = container.querySelector('[data-testid="crossfadio-mini-player-expanded"]') as HTMLDivElement;

    act(() => {
      card.dispatchEvent(pointerEvent('pointerdown', 900, 30));
      window.dispatchEvent(pointerEvent('pointermove', 2000, 2000));
      window.dispatchEvent(pointerEvent('pointerup', 2000, 2000));
    });

    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    // 1200 - 300 - 12 = 888, 800 - 54 - 12 = 734
    expect(wrapper.style.left).toBe('888px');
    expect(wrapper.style.top).toBe('734px');

    act(() => {
      setViewport(640, 480);
      window.dispatchEvent(new Event('resize'));
    });

    // 640 - 300 - 12 = 328, 480 - 54 - 12 = 414
    expect(wrapper.style.left).toBe('328px');
    expect(wrapper.style.top).toBe('414px');
  });

  it('does not start dragging from action buttons marked with data-no-drag', () => {
    renderOverlay();
    const nextBtn = container.querySelector('button[title="下一首"]') as HTMLButtonElement;
    expect(nextBtn.dataset.noDrag).toBe('true');

    act(() => {
      nextBtn.dispatchEvent(pointerEvent('pointerdown', 1100, 30));
      window.dispatchEvent(pointerEvent('pointermove', 500, 300));
      window.dispatchEvent(pointerEvent('pointerup', 500, 300));
    });

    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    expect(wrapper.style.left).toBe('');
    expect(wrapper.style.top).toBe('16px');
    expect(wrapper.style.right).toBe('18px');
    expect(window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY)).toBeNull();
  });

  it('collapses without re-running initRuntime, hides segue, supports dragging while collapsed, and expands on click', async () => {
    useCrossfadioRadioStore.setState({
      activeSegue: {
        requestId: 'req-1',
        say: '接下来为你播放米津玄师',
        audioUrl: null,
        speechDurationSec: 0,
        fromTrackId: null,
        toTrackId: '1991',
        startedPlayback: false,
        ready: true
      }
    });

    renderOverlay();
    expect(initRuntimeMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="crossfadio-mini-player-segue"]')).toBeTruthy();

    const collapseBtn = container.querySelector('button[aria-label="收起迷你播放器"]') as HTMLButtonElement;
    act(() => {
      collapseBtn.click();
    });

    expect(initRuntimeMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="crossfadio-mini-player-segue"]')).toBeNull();
    const orb = container.querySelector('[data-testid="crossfadio-mini-player-collapsed"]') as HTMLButtonElement;
    expect(orb).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY) || '{}')).toEqual({
      collapsed: true
    });

    // Dragging the collapsed orb moves it without expanding
    act(() => {
      orb.dispatchEvent(pointerEvent('pointerdown', 1150, 30));
      window.dispatchEvent(pointerEvent('pointermove', 950, 230));
      window.dispatchEvent(pointerEvent('pointerup', 950, 230));
      orb.click();
    });

    expect(container.querySelector('[data-testid="crossfadio-mini-player-collapsed"]')).toBeTruthy();
    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    // Default collapsed orb startLeft = 1200 - 44 - 18 = 1138, dx = -200 => 938; startTop = 16, dy = +200 => 216
    expect(wrapper.style.left).toBe('938px');
    expect(wrapper.style.top).toBe('216px');
    expect(JSON.parse(window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY) || '{}')).toEqual({
      x: 938,
      y: 216,
      collapsed: true
    });

    // Normal click expands back without re-running initRuntime
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      orb.click();
    });

    expect(initRuntimeMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="crossfadio-mini-player-expanded"]')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY) || '{}')).toEqual({
      x: 938,
      y: 216,
      collapsed: false
    });
  });

  it('switches both playback indicators and restores the radio icon on pause', () => {
    window.localStorage.setItem(OVERLAY_LAYOUT_STORAGE_KEY, JSON.stringify({ collapsed: true }));
    root = createRoot(container);
    act(() => {
      root?.render(<>
        <RadioSidebarIcon active={false} size={16} />
        <MiniPlayerOverlay onOpenPanel={vi.fn()} />
      </>);
    });
    const orb = container.querySelector('[data-testid="crossfadio-mini-player-collapsed"]')!;
    expect(container.querySelectorAll('[data-placement="sidebar"] > span')).toHaveLength(3);
    expect(orb.querySelectorAll('[data-placement="overlay"] > span')).toHaveLength(5);
    expect(orb.querySelector('svg')).toBeNull();
    act(() => { useCrossfadioRadioStore.setState({ isPlaying: false }); });
    expect(container.querySelector('.crossfadio-equalizer')).toBeNull();
    expect(orb.querySelector('svg')).toBeTruthy();
    act(() => { useCrossfadioRadioStore.setState({ isPlaying: true }); });
    expect(container.querySelectorAll('.crossfadio-equalizer')).toHaveLength(2);
  });

  it('keeps the collapsed cover and dims it only while playing', () => {
    window.localStorage.setItem(OVERLAY_LAYOUT_STORAGE_KEY, JSON.stringify({ collapsed: true }));
    useCrossfadioRadioStore.setState(({ nowPlaying }) => ({
      nowPlaying: { ...nowPlaying!, coverImgUrl: '/cover.jpg' }
    }));
    renderOverlay();
    const orb = container.querySelector('[data-testid="crossfadio-mini-player-collapsed"]')!;
    const cover = orb.querySelector('img')!;
    expect(cover.style.backgroundColor).toBeTruthy();
    expect(cover.style.filter).toContain('brightness');
    expect(orb.querySelector('.crossfadio-equalizer')).toBeTruthy();
    act(() => { useCrossfadioRadioStore.setState({ isPlaying: false }); });
    expect(orb.querySelector('img')).toBe(cover);
    expect(cover.style.backgroundColor).toBe('');
    expect(cover.style.filter).toBe('');
    expect(orb.querySelector('.crossfadio-equalizer')).toBeNull();
    act(() => { cover.dispatchEvent(new Event('error')); });
    expect(orb.querySelector('img')).toBeNull();
    expect(orb.querySelector('svg')).toBeTruthy();
    act(() => { useCrossfadioRadioStore.setState({ isPlaying: true }); });
    expect(orb.querySelector('.crossfadio-equalizer')).toBeTruthy();
  });

  it('restores saved position and collapsed state from localStorage on mount', () => {
    window.localStorage.setItem(
      OVERLAY_LAYOUT_STORAGE_KEY,
      JSON.stringify({ x: 120, y: 240, collapsed: true })
    );

    renderOverlay();

    const wrapper = container.querySelector('[data-testid="crossfadio-mini-player-root"]') as HTMLDivElement;
    expect(wrapper.style.left).toBe('120px');
    expect(wrapper.style.top).toBe('240px');
    expect(container.querySelector('[data-testid="crossfadio-mini-player-collapsed"]')).toBeTruthy();
  });

  it('positions activeSegue bubble below in the top half and above in the bottom half', () => {
    useCrossfadioRadioStore.setState({
      activeSegue: {
        requestId: 'req-2',
        say: '夜深了，来点安静的旋律',
        audioUrl: null,
        speechDurationSec: 0,
        fromTrackId: null,
        toTrackId: '1991',
        startedPlayback: false,
        ready: true
      }
    });

    renderOverlay();

    const topBubble = container.querySelector('[data-testid="crossfadio-mini-player-segue"]') as HTMLDivElement;
    expect(topBubble.style.top).toBe('calc(100% + 8px)');
    expect(topBubble.style.bottom).toBe('');
    expect(topBubble.style.right).toBe('0px');

    const card = container.querySelector('[data-testid="crossfadio-mini-player-expanded"]') as HTMLDivElement;
    act(() => {
      card.dispatchEvent(pointerEvent('pointerdown', 900, 30));
      window.dispatchEvent(pointerEvent('pointermove', 300, 630));
      window.dispatchEvent(pointerEvent('pointerup', 300, 630));
    });

    const bottomLeftBubble = container.querySelector('[data-testid="crossfadio-mini-player-segue"]') as HTMLDivElement;
    expect(bottomLeftBubble.style.bottom).toBe('calc(100% + 8px)');
    expect(bottomLeftBubble.style.top).toBe('');
    expect(bottomLeftBubble.style.left).toBe('0px');
  });
});
