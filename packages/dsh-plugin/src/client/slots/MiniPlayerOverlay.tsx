import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GripVertical, Heart, Minimize2, Pause, Play, Radio, SkipForward } from 'lucide-react';
import { useCrossfadioRadioStore } from '../store/radio-store';
import { PlayingEqualizer } from './PlayingEqualizer';

export const OVERLAY_LAYOUT_STORAGE_KEY = 'crossfadio:dsh-mini-player:layout:v1';

const VIEWPORT_MARGIN = 12;
const DEFAULT_RIGHT_OFFSET = 18;
const DEFAULT_TOP_OFFSET = 16;
const DRAG_THRESHOLD_PX = 4;
const DEFAULT_EXPANDED_SIZE = { width: 300, height: 54 };
const COLLAPSED_ORB_SIZE = { width: 44, height: 44 };

export type OverlayPosition = { x: number; y: number };
export type PersistedOverlayLayout = { x?: number; y?: number; collapsed?: boolean };

export function getTopSafeInset(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_TOP_OFFSET;
  }
  try {
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-top-clearance').trim();
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed + 12);
    }
  } catch {
    // Ignore getComputedStyle failures in non-browser test environments
  }
  return DEFAULT_TOP_OFFSET;
}

export function clampOverlayPosition(
  pos: OverlayPosition,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  minTop = DEFAULT_TOP_OFFSET
): OverlayPosition {
  const minX = VIEWPORT_MARGIN;
  const maxX = Math.max(minX, viewport.width - size.width - VIEWPORT_MARGIN);
  const minY = Math.max(VIEWPORT_MARGIN, minTop);
  const maxY = Math.max(minY, viewport.height - size.height - VIEWPORT_MARGIN);

  return {
    x: Math.round(Math.min(Math.max(pos.x, minX), maxX)),
    y: Math.round(Math.min(Math.max(pos.y, minY), maxY))
  };
}

export function loadPersistedOverlayLayout(): PersistedOverlayLayout {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(OVERLAY_LAYOUT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const layout: PersistedOverlayLayout = {};
    if (
      typeof record.x === 'number' &&
      Number.isFinite(record.x) &&
      typeof record.y === 'number' &&
      Number.isFinite(record.y)
    ) {
      layout.x = record.x;
      layout.y = record.y;
    }
    if (typeof record.collapsed === 'boolean') {
      layout.collapsed = record.collapsed;
    }
    return layout;
  } catch {
    return {};
  }
}

export function savePersistedOverlayLayout(layout: PersistedOverlayLayout): void {
  if (typeof window === 'undefined') return;
  try {
    const next: PersistedOverlayLayout = {};
    if (
      typeof layout.x === 'number' &&
      Number.isFinite(layout.x) &&
      typeof layout.y === 'number' &&
      Number.isFinite(layout.y)
    ) {
      next.x = Math.round(layout.x);
      next.y = Math.round(layout.y);
    }
    if (typeof layout.collapsed === 'boolean') {
      next.collapsed = layout.collapsed;
    }
    window.localStorage.setItem(OVERLAY_LAYOUT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

type DragSession = {
  pointerId: number;
  captureTarget: HTMLElement | null;
  startClientX: number;
  startClientY: number;
  startLeft: number;
  startTop: number;
  width: number;
  height: number;
  moved: boolean;
  lastPos: OverlayPosition | null;
};

export type MiniPlayerOverlayProps = {
  onOpenPanel?: () => void;
};

export function MiniPlayerOverlay({ onOpenPanel }: MiniPlayerOverlayProps) {
  const initRuntime = useCrossfadioRadioStore((s) => s.initRuntime);
  const authenticated = useCrossfadioRadioStore((s) => s.authenticated);
  const nowPlaying = useCrossfadioRadioStore((s) => s.nowPlaying);
  const isPlaying = useCrossfadioRadioStore((s) => s.isPlaying);
  const activeSegue = useCrossfadioRadioStore((s) => s.activeSegue);
  const likedIds = useCrossfadioRadioStore((s) => s.likedIds);
  const djBusy = useCrossfadioRadioStore((s) => s.djBusy);
  const djProgressText = useCrossfadioRadioStore((s) => s.djProgressText);
  const togglePlayPause = useCrossfadioRadioStore((s) => s.togglePlayPause);
  const playNext = useCrossfadioRadioStore((s) => s.playNext);
  const toggleLikeCurrent = useCrossfadioRadioStore((s) => s.toggleLikeCurrent);

  const [failedCover, setFailedCover] = useState<string>();
  const [initialLayout] = useState<PersistedOverlayLayout>(() => loadPersistedOverlayLayout());
  const [position, setPosition] = useState<OverlayPosition | null>(() => (
    typeof initialLayout.x === 'number' && typeof initialLayout.y === 'number'
      ? { x: initialLayout.x, y: initialLayout.y }
      : null
  ));
  const [collapsed, setCollapsed] = useState<boolean>(() => Boolean(initialLayout.collapsed));
  const [isDragging, setIsDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const positionRef = useRef<OverlayPosition | null>(position);
  const collapsedRef = useRef<boolean>(collapsed);

  positionRef.current = position;
  collapsedRef.current = collapsed;

  useEffect(() => {
    return initRuntime();
  }, [initRuntime]);

  const getOverlaySize = useCallback((): { width: number; height: number } => {
    const fallback = collapsedRef.current ? COLLAPSED_ORB_SIZE : DEFAULT_EXPANDED_SIZE;
    const el = containerRef.current;
    if (!el) return fallback;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return fallback;
  }, []);

  const clampCurrentPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    setPosition((prev) => {
      if (!prev) return prev;
      const clamped = clampOverlayPosition(
        prev,
        getOverlaySize(),
        { width: window.innerWidth, height: window.innerHeight },
        getTopSafeInset()
      );
      if (clamped.x === prev.x && clamped.y === prev.y) {
        return prev;
      }
      return clamped;
    });
  }, [getOverlaySize]);

  useEffect(() => {
    clampCurrentPosition();
  }, [collapsed, clampCurrentPosition]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = (): void => {
      clampCurrentPosition();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampCurrentPosition]);

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      if (suppressClickTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, []);

  const scheduleResetSuppressedClick = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 0);
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (typeof window === 'undefined') return;
    if (e.button !== 0 && e.pointerType !== 'touch') return;

    const target = e.target as HTMLElement | null;
    if (target?.closest?.('[data-no-drag="true"]')) return;

    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;

    const topInset = getTopSafeInset();
    const fallbackSize = collapsedRef.current ? COLLAPSED_ORB_SIZE : DEFAULT_EXPANDED_SIZE;
    const el = containerRef.current;
    const rect = el?.getBoundingClientRect();
    const hasMeasuredRect = Boolean(rect && rect.width > 0 && rect.height > 0);
    const width = hasMeasuredRect ? rect!.width : fallbackSize.width;
    const height = hasMeasuredRect ? rect!.height : fallbackSize.height;
    const currentPos = positionRef.current;
    const startLeft = hasMeasuredRect
      ? rect!.left
      : (currentPos ? currentPos.x : window.innerWidth - width - DEFAULT_RIGHT_OFFSET);
    const startTop = hasMeasuredRect
      ? rect!.top
      : (currentPos ? currentPos.y : topInset);

    const captureTarget = e.currentTarget;
    try {
      if (typeof captureTarget.setPointerCapture === 'function') {
        captureTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      // Ignore pointer capture errors on synthetic events
    }

    dragSessionRef.current = {
      pointerId: e.pointerId,
      captureTarget,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft,
      startTop,
      width,
      height,
      moved: false,
      lastPos: null
    };

    const onPointerMove = (evt: Event): void => {
      const drag = dragSessionRef.current;
      if (!drag) return;
      const moveEvt = evt as PointerEvent;
      if (
        typeof moveEvt.pointerId === 'number' &&
        typeof drag.pointerId === 'number' &&
        moveEvt.pointerId !== drag.pointerId
      ) {
        return;
      }

      const dx = moveEvt.clientX - drag.startClientX;
      const dy = moveEvt.clientY - drag.startClientY;

      if (!drag.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        drag.moved = true;
        setIsDragging(true);
      }

      if (drag.moved) {
        const nextPos = clampOverlayPosition(
          { x: drag.startLeft + dx, y: drag.startTop + dy },
          { width: drag.width, height: drag.height },
          { width: window.innerWidth, height: window.innerHeight },
          getTopSafeInset()
        );
        drag.lastPos = nextPos;
        setPosition(nextPos);
      }
    };

    const endDrag = (evt: Event): void => {
      const drag = dragSessionRef.current;
      if (!drag) return;
      const endEvt = evt as PointerEvent;
      if (
        typeof endEvt.pointerId === 'number' &&
        typeof drag.pointerId === 'number' &&
        endEvt.pointerId !== drag.pointerId
      ) {
        return;
      }

      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      dragSessionRef.current = null;
      setIsDragging(false);

      try {
        if (
          drag.captureTarget &&
          typeof drag.captureTarget.releasePointerCapture === 'function' &&
          typeof drag.pointerId === 'number'
        ) {
          drag.captureTarget.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore releasePointerCapture errors
      }

      if (drag.moved) {
        const dx = typeof endEvt.clientX === 'number' ? endEvt.clientX - drag.startClientX : 0;
        const dy = typeof endEvt.clientY === 'number' ? endEvt.clientY - drag.startClientY : 0;
        const finalPos = drag.lastPos ?? clampOverlayPosition(
          { x: drag.startLeft + dx, y: drag.startTop + dy },
          { width: drag.width, height: drag.height },
          { width: window.innerWidth, height: window.innerHeight },
          getTopSafeInset()
        );
        setPosition(finalPos);
        savePersistedOverlayLayout({
          x: finalPos.x,
          y: finalPos.y,
          collapsed: collapsedRef.current
        });
        suppressNextClickRef.current = true;
        scheduleResetSuppressedClick();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    cleanupListenersRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    };
  }, [scheduleResetSuppressedClick]);

  const handleOpenPanel = (): void => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    onOpenPanel?.();
  };

  const handleCollapse = (): void => {
    setCollapsed(true);
    savePersistedOverlayLayout({
      ...(positionRef.current ? { x: positionRef.current.x, y: positionRef.current.y } : {}),
      collapsed: true
    });
  };

  const handleExpandFromCollapsed = (): void => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    setCollapsed(false);
    savePersistedOverlayLayout({
      ...(positionRef.current ? { x: positionRef.current.x, y: positionRef.current.y } : {}),
      collapsed: false
    });
  };

  const topSafeInset = getTopSafeInset();
  const liked = nowPlaying ? Boolean(likedIds[nowPlaying.ncmId]) : false;
  const coverUrl = nowPlaying?.coverImgUrl;
  const showCover = coverUrl && coverUrl !== failedCover;

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
  const bubbleBelow = position === null || position.y < viewportHeight / 2;
  const bubbleAlignLeft = position !== null && position.x < viewportWidth / 2;

  const rootPositionStyle: React.CSSProperties = position !== null
    ? { left: position.x, top: position.y }
    : { top: topSafeInset, right: DEFAULT_RIGHT_OFFSET };

  return (
    <div
      ref={containerRef}
      data-testid="crossfadio-mini-player-root"
      style={{
        position: 'fixed',
        ...rootPositionStyle,
        zIndex: 45,
        display: 'flex',
        flexDirection: 'column',
        alignItems: bubbleAlignLeft ? 'flex-start' : 'flex-end',
        pointerEvents: 'none',
        fontFamily: 'inherit'
      }}
    >
      {!collapsed && activeSegue?.say && (
        <div
          data-testid="crossfadio-mini-player-segue"
          style={{
            position: 'absolute',
            ...(bubbleBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
            ...(bubbleAlignLeft ? { left: 0 } : { right: 0 }),
            pointerEvents: 'auto',
            width: 'max-content',
            maxWidth: 320,
            padding: '8px 12px',
            borderRadius: 12,
            background: 'var(--dsw-alias-bg-elevated, rgba(24, 26, 32, 0.94))',
            color: 'var(--dsw-alias-text-primary, #f4f4f6)',
            border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.1))',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.22)',
            fontSize: 12,
            lineHeight: 1.5
          }}
        >
          <span style={{ color: 'var(--dsw-alias-brand-primary, #6b8afd)', fontWeight: 600, marginRight: 6 }}>
            AI DJ
          </span>
          {activeSegue.say}
        </div>
      )}

      {collapsed ? (
        <button
          type="button"
          data-testid="crossfadio-mini-player-collapsed"
          onPointerDown={handlePointerDown}
          onClick={handleExpandFromCollapsed}
          title="展开迷你播放器（可拖动）"
          aria-label="展开迷你播放器"
          style={{
            position: 'relative',
            pointerEvents: 'auto',
            touchAction: 'none',
            userSelect: isDragging ? 'none' : undefined,
            width: 44,
            height: 44,
            padding: 0,
            borderRadius: 9999,
            background: 'var(--dsw-alias-bg-elevated, rgba(24, 26, 32, 0.94))',
            color: showCover && isPlaying ? '#fff' : 'var(--dsw-alias-text-primary, #f4f4f6)',
            border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.14))',
            boxShadow: '0 10px 30px rgba(0, 0, 0, 0.25)',
            backdropFilter: 'blur(12px)',
            cursor: isDragging ? 'grabbing' : 'grab',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          {showCover && (
            <img
              key={coverUrl}
              src={coverUrl}
              onError={() => setFailedCover(coverUrl)}
              onLoad={() => setFailedCover(undefined)}
              alt={nowPlaying?.name ?? 'cover'}
              draggable={false}
              style={{
                width: 34, height: 34, borderRadius: 9999, objectFit: 'cover',
                backgroundColor: isPlaying ? '#484b54' : undefined,
                filter: isPlaying ? 'brightness(0.55)' : undefined
              }}
            />
          )}
          {!showCover && !isPlaying && <Radio size={18} />}
          {isPlaying && <PlayingEqualizer placement="overlay" />}
        </button>
      ) : (
        <div
          data-testid="crossfadio-mini-player-expanded"
          onPointerDown={handlePointerDown}
          style={{
            pointerEvents: 'auto',
            touchAction: 'none',
            userSelect: isDragging ? 'none' : undefined,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 10px',
            minWidth: 260,
            maxWidth: 360,
            borderRadius: 14,
            background: 'var(--dsw-alias-bg-elevated, rgba(24, 26, 32, 0.94))',
            color: 'var(--dsw-alias-text-primary, #f4f4f6)',
            border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.12))',
            boxShadow: '0 10px 30px rgba(0, 0, 0, 0.25)',
            backdropFilter: 'blur(12px)'
          }}
        >
          <span
            aria-label="拖动迷你播放器"
            title="按住拖动位置"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--dsw-alias-text-secondary, #9aa0a8)',
              cursor: isDragging ? 'grabbing' : 'grab',
              flexShrink: 0,
              opacity: 0.75
            }}
          >
            <GripVertical size={14} />
          </span>

          <button
            type="button"
            onClick={handleOpenPanel}
            title="打开 AI DJ 电台"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flex: 1,
              minWidth: 0,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: isDragging ? 'grabbing' : 'pointer',
              padding: 0,
              textAlign: 'left'
            }}
          >
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={nowPlaying?.name ?? 'cover'}
                draggable={false}
                style={{ width: 34, height: 34, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 8,
                  background: 'var(--dsw-alias-bg-muted, rgba(255,255,255,0.08))',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <Radio size={16} />
              </div>
            )}

            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
              >
                {nowPlaying?.name || (authenticated ? 'Crossfadio AI DJ' : '点击登录网易云音乐')}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--dsw-alias-text-secondary, #9aa0a8)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
              >
                {djBusy && djProgressText
                  ? djProgressText
                  : (nowPlaying?.artists?.join(' / ') || (authenticated ? '等待开始播放' : '扫码即可启用电台'))}
              </div>
            </div>
          </button>

          {authenticated && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                data-no-drag="true"
                onClick={() => void toggleLikeCurrent()}
                title="红心收藏"
                style={iconBtnStyle}
              >
                <Heart size={14} fill={liked ? '#ef4444' : 'none'} color={liked ? '#ef4444' : 'currentColor'} />
              </button>
              <button
                type="button"
                data-no-drag="true"
                onClick={() => void togglePlayPause()}
                title={isPlaying ? '暂停' : '播放'}
                style={primaryIconBtnStyle}
              >
                {isPlaying ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <button
                type="button"
                data-no-drag="true"
                onClick={() => void playNext('skip')}
                title="下一首"
                style={iconBtnStyle}
              >
                <SkipForward size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            data-no-drag="true"
            onClick={handleCollapse}
            title="收起迷你播放器"
            aria-label="收起迷你播放器"
            style={{
              ...iconBtnStyle,
              color: 'var(--dsw-alias-text-secondary, #9aa0a8)',
              flexShrink: 0
            }}
          >
            <Minimize2 size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

const iconBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: 8,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center'
};

const primaryIconBtnStyle: React.CSSProperties = {
  ...iconBtnStyle,
  background: 'var(--dsw-alias-brand-primary, #4d6bfe)',
  color: '#ffffff'
};
