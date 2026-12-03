import React from 'react';
import { Disc3, ListPlus, Play, Radio, Sparkles } from 'lucide-react';
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client';
import { crossfadioApi, type QueueTrackDto } from '../api';
import { useCrossfadioRadioStore } from '../store/radio-store';

type RecommendMeta = {
  query?: string;
  mode?: string;
  reason?: string | null;
  tracks?: QueueTrackDto[];
};

export function CrossfadioRecommendCard({ phase, block, toolName }: ToolCallViewProps) {
  const playTrack = useCrossfadioRadioStore((s) => s.playTrack);
  const refreshState = useCrossfadioRadioStore((s) => s.refreshState);

  if (phase === 'preparing' || phase === 'start') {
    return (
      <div style={cardStyle}>
        <div style={headerRowStyle}>
          <Radio size={14} />
          <span>AI DJ 正在检索网易云可播曲目…</span>
        </div>
      </div>
    );
  }

  const rawBlock = block as { meta?: unknown; isError?: boolean };
  const meta = (rawBlock.meta && typeof rawBlock.meta === 'object' ? rawBlock.meta : {}) as RecommendMeta;
  const tracks = Array.isArray(meta.tracks) ? meta.tracks : [];

  return (
    <div style={cardStyle}>
      <div style={headerRowStyle}>
        <Disc3 size={14} color="var(--dsw-alias-brand-primary, #6b8afd)" />
        <span style={{ fontWeight: 600 }}>
          {toolName === 'crossfadio_recommend' ? `AI DJ 选曲：${meta.query ?? '推荐曲目'}` : '电台曲目'}
        </span>
        {meta.reason && (
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
            {meta.reason}
          </span>
        )}
      </div>

      {tracks.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          {tracks.map((track) => (
            <div key={track.ncmId} style={trackRowStyle}>
              {track.coverImgUrl ? (
                <img
                  src={track.coverImgUrl}
                  alt={track.name ?? track.ncmId}
                  style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }}
                />
              ) : (
                <div style={fallbackCoverStyle}>
                  <Radio size={14} />
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={trackNameStyle}>{track.name ?? track.ncmId}</div>
                <div style={trackArtistStyle}>{(track.artists ?? []).join(' / ')}</div>
              </div>
              <button
                type="button"
                onClick={() => void playTrack(track)}
                style={actionBtnStyle}
                title="立即播放"
              >
                <Play size={12} /> 播放
              </button>
              <button
                type="button"
                onClick={() => {
                  void crossfadioApi.appendQueue([track], 'after_current').then(() => refreshState());
                }}
                style={secondaryBtnStyle}
                title="插播到下一首"
              >
                <ListPlus size={12} /> 下一首
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, marginTop: 6, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
          未返回可播曲目结果。
        </div>
      )}
    </div>
  );
}

export function CrossfadioStatusToolCard({ phase, block, toolName }: ToolCallViewProps) {
  if (phase === 'preparing' || phase === 'start') {
    return (
      <div style={cardStyle}>
        <div style={headerRowStyle}>
          <Sparkles size={14} />
          <span>正在同步电台状态（{toolName}）…</span>
        </div>
      </div>
    );
  }

  const rawBlock = block as { meta?: unknown };
  const meta = (rawBlock.meta && typeof rawBlock.meta === 'object' ? rawBlock.meta : {}) as {
    message?: string;
    activeDirective?: string;
    nowPlaying?: { name?: string; artists?: string[] };
  };

  return (
    <div style={cardStyle}>
      <div style={headerRowStyle}>
        <Radio size={14} color="var(--dsw-alias-brand-primary, #6b8afd)" />
        <span style={{ fontWeight: 600 }}>
          {meta.nowPlaying?.name
            ? `当前播放：《${meta.nowPlaying.name}》`
            : meta.activeDirective
              ? `听歌指令：${meta.activeDirective}`
              : meta.message || `已执行 ${toolName}`}
        </span>
      </div>
      {meta.message && (
        <div style={{ marginTop: 4, fontSize: 12, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
          {meta.message}
        </div>
      )}
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  borderRadius: 12,
  padding: '10px 12px',
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.12))',
  background: 'var(--dsw-alias-bg-secondary, rgba(255,255,255,0.03))',
  color: 'var(--dsw-alias-text-primary, inherit)',
  fontSize: 13
};

const headerRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8
};

const trackRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 8px',
  borderRadius: 8,
  background: 'var(--dsw-alias-bg-elevated, rgba(0,0,0,0.16))'
};

const fallbackCoverStyle: React.CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-muted, rgba(255,255,255,0.08))',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0
};

const trackNameStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis'
};

const trackArtistStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-text-secondary, #9aa0a8)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis'
};

const actionBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 8px',
  borderRadius: 6,
  border: 'none',
  background: 'var(--dsw-alias-brand-primary, #4d6bfe)',
  color: '#fff',
  fontSize: 11,
  cursor: 'pointer',
  flexShrink: 0
};

const secondaryBtnStyle: React.CSSProperties = {
  ...actionBtnStyle,
  background: 'var(--dsw-alias-bg-muted, rgba(255,255,255,0.1))',
  color: 'var(--dsw-alias-text-primary, inherit)'
};
