import React, { useEffect } from 'react';
import { Heart, Pause, Play, Radio, SkipForward } from 'lucide-react';
import { useCrossfadioRadioStore } from '../store/radio-store';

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

  useEffect(() => {
    return initRuntime();
  }, [initRuntime]);

  const openRadioPanel = (): void => {
    onOpenPanel?.();
  };

  const liked = nowPlaying ? Boolean(likedIds[nowPlaying.ncmId]) : false;
  const coverUrl = nowPlaying?.coverImgUrl;

  return (
    <div
      style={{
        position: 'fixed',
        right: 18,
        bottom: 18,
        zIndex: 45,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 8,
        pointerEvents: 'none',
        fontFamily: 'inherit'
      }}
    >
      {activeSegue?.say && (
        <div
          style={{
            pointerEvents: 'auto',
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

      <div
        style={{
          pointerEvents: 'auto',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '8px 12px',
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
        <button
          type="button"
          onClick={openRadioPanel}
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
            cursor: 'pointer',
            padding: 0,
            textAlign: 'left'
          }}
        >
          {coverUrl ? (
            <img
              src={coverUrl}
              alt={nowPlaying?.name ?? 'cover'}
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
              onClick={() => void toggleLikeCurrent()}
              title="红心收藏"
              style={iconBtnStyle}
            >
              <Heart size={14} fill={liked ? '#ef4444' : 'none'} color={liked ? '#ef4444' : 'currentColor'} />
            </button>
            <button
              type="button"
              onClick={() => void togglePlayPause()}
              title={isPlaying ? '暂停' : '播放'}
              style={primaryIconBtnStyle}
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button
              type="button"
              onClick={() => void playNext('skip')}
              title="下一首"
              style={iconBtnStyle}
            >
              <SkipForward size={14} />
            </button>
          </div>
        )}
      </div>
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
