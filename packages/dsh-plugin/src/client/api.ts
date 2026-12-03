export type QueueTrackDto = {
  ncmId: string;
  query?: string;
  name?: string;
  artists?: string[];
  durationMs?: number;
  coverImgUrl?: string | null;
};

export type LocalAccountDto = {
  ncmId: string;
  nickname: string | null;
  avatarUrl: string | null;
  active: boolean;
  lastSeenAt: string;
};

export type LocalSessionDto = {
  ok: true;
  hasCookie: boolean;
  activeNcmId: string | null;
  profile: Record<string, unknown> | null;
  accounts: LocalAccountDto[];
};

export type RadioSnapshotDto = {
  authenticated: boolean;
  session: LocalSessionDto;
  nowPlaying: QueueTrackDto | null;
  queue: QueueTrackDto[];
  currentIndex: number;
  revision: number;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  segueEnabled: boolean;
  activeDirective: { text: string; expiresAt: string } | null;
  recentSegues: Array<{ say: string; createdAt?: string }>;
  tasteSummary: string | null;
  exclusionsCount: number;
};

export type SearchTrackDto = {
  id: string;
  name: string;
  artists: string[];
  artist: string;
  durationMs: number;
  coverImgUrl: string | null;
  eligible: boolean;
  reason?: string;
};

export type CrossfadioSettingsDto = {
  discoveryMode: 'explore' | 'comfort';
  autoFillBatchSize: number;
  dailyThemeEnabled: boolean;
  lyricsSelectionMode: string;
  tts: {
    enabled: boolean;
    provider: 'aliyun-qwen' | 'openai-compatible' | 'tencent-cloud';
    voice: string;
  };
  city: string | null;
};

export type TasteSummaryResponseDto = {
  ok: true;
  userId?: string;
  tasteProfile?: { summary?: string; preferences?: Record<string, unknown> } | null;
  tasteUpdatedAt?: string | null;
  personalContext?: { summary?: string } | null;
  activeDirective?: { text: string; expiresAt: string } | null;
  exclusions?: Array<{ id: string; entityType: string; displayName: string }>;
};

let routePrefix = '/api/crossfadio';

export function setApiRoutePrefix(prefix: string): void {
  const trimmed = prefix.trim() || '/api/crossfadio';
  routePrefix = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

export function getApiRoutePrefix(): string {
  return routePrefix;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${routePrefix}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = typeof (data as { message?: unknown }).message === 'string'
      ? (data as { message: string }).message
      : typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export const crossfadioApi = {
  getSession: () => requestJson<LocalSessionDto>('/ncm/session'),
  createQr: () => requestJson<{ ok: true; key: string; qrimg: string; qrurl: string }>('/ncm/qr', { method: 'POST', body: '{}' }),
  checkQrStatus: (key: string) =>
    requestJson<{
      ok: true;
      code: number;
      hint: string;
      message: string;
      hasCookie: boolean;
      ncmId?: string;
    }>(`/ncm/qr/status?key=${encodeURIComponent(key)}`),
  switchAccount: (ncmId: string) =>
    requestJson<LocalSessionDto>('/ncm/accounts/switch', { method: 'POST', body: JSON.stringify({ ncmId }) }),
  logout: () => requestJson<LocalSessionDto>('/ncm/logout', { method: 'POST', body: '{}' }),

  getRadioState: () => requestJson<{ ok: true } & RadioSnapshotDto>('/radio/state'),
  syncRadioState: (patch: {
    nowPlaying?: QueueTrackDto | null;
    isPlaying?: boolean;
    positionSec?: number;
    durationSec?: number;
    segueEnabled?: boolean;
  }) => requestJson<{ ok: true } & RadioSnapshotDto>('/radio/state', { method: 'POST', body: JSON.stringify(patch) }),

  appendQueue: (tracks: QueueTrackDto[], position: 'end' | 'after_current' = 'end') =>
    requestJson<{ ok: true; queue: QueueTrackDto[]; currentIndex: number; revision: number }>(
      '/queue/append',
      { method: 'POST', body: JSON.stringify({ tracks, position }) }
    ),
  reorderQueue: (queue: QueueTrackDto[], currentIndex: number, revision?: number) =>
    requestJson<{ ok: true; queue: QueueTrackDto[]; currentIndex: number; revision: number }>(
      '/queue/reorder',
      { method: 'POST', body: JSON.stringify({ queue, currentIndex, revision }) }
    ),
  removeQueueTrack: (trackId: string) =>
    requestJson<{ ok: boolean; message: string; state: RadioSnapshotDto }>(
      `/queue/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' }
    ),
  clearQueue: () => requestJson<{ ok: boolean; message: string; state: RadioSnapshotDto }>('/queue/clear', { method: 'POST', body: '{}' }),

  triggerDjNext: () => requestJson<{ ok: boolean; running: boolean }>('/dj/next', { method: 'POST', body: '{}' }),
  sendFeedback: (payload: {
    action: 'like' | 'unlike' | 'dislike' | 'skip' | 'complete';
    track: { ncmId: string; name?: string; artists?: string[]; durationMs?: number };
    playedSec?: number;
    clientEpisodeId?: string;
  }) => requestJson<{ ok: boolean }>('/dj/feedback', { method: 'POST', body: JSON.stringify(payload) }),

  getTrackUrl: (id: string) =>
    requestJson<{ ok: true; ncmId: string; url: string; br: number; size: number }>(`/tracks/${encodeURIComponent(id)}/url`),
  getTrackLyric: (id: string) =>
    requestJson<{ ok: true; ncmId: string; lyric: { id: string; lyric: string; translation: string | null } | null }>(
      `/tracks/${encodeURIComponent(id)}/lyric`
    ),
  searchTracks: (q: string, limit = 10) =>
    requestJson<{ ok: true; tracks: SearchTrackDto[] }>(`/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  triggerSegue: (payload: {
    clientRequestId?: string;
    from: { id: string; name: string; artist: string };
    to: { id: string; name: string; artist: string };
  }) => requestJson<{ ok: true; requestId: string; clientRequestId: string | null }>('/segue/trigger', {
    method: 'POST',
    body: JSON.stringify(payload)
  }),

  setDirective: (directive: string, ttlMinutes?: number) =>
    requestJson<{ ok: boolean; directive: { text: string; expiresAt: string } | null; message: string }>('/directive', {
      method: 'PUT',
      body: JSON.stringify({ directive, ...(ttlMinutes ? { ttlMinutes } : {}) })
    }),
  clearDirective: () =>
    requestJson<{ ok: boolean; directive: null; message: string }>('/directive', { method: 'DELETE' }),

  getTasteProfile: () => requestJson<TasteSummaryResponseDto>('/taste-profile'),
  runTasteAnalysis: () =>
    requestJson<{ ok: boolean; summary: string | null; message: string }>('/taste-analysis', {
      method: 'POST',
      body: '{}'
    }),

  getSettings: () => requestJson<{ ok: true; settings: CrossfadioSettingsDto }>('/settings'),
  updateSettings: (patch: {
    discoveryMode?: 'explore' | 'comfort';
    autoFillBatchSize?: number;
    dailyThemeEnabled?: boolean;
    ttsVoice?: string;
    city?: string | null;
  }) => requestJson<{ ok: true; settings: CrossfadioSettingsDto }>('/settings', {
    method: 'PUT',
    body: JSON.stringify(patch)
  })
};
