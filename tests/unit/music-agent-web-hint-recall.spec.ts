import { describe, expect, it, vi } from 'vitest';
import { CandidatePool } from '@crossfadio/core/server/music-agent/candidates.js';
import type { EntityRecallNcmClient } from '@crossfadio/core/server/music-agent/entity-recall.js';
import { recallFromWebDiscoveryHints } from '@crossfadio/core/server/music-agent/web-hint-recall.js';
import type { MusicAgentContextSummary, MusicEntityHint } from '@crossfadio/core/server/music-agent/schema.js';

describe('MusicAgent web hint recall', () => {
  it('recalls sourced artist hints through entity recall with web-hint provenance', async () => {
    const pool = new CandidatePool();
    const consumeNcmSearch = vi.fn(() => true);
    const ncmClient = ncmClientStub({
      searchArtists: vi.fn(async () => [{ id: 'artist-1', name: 'Fresh Artist' }]),
      getArtistTopSongs: vi.fn(async () => [{
        id: 'web-track-1',
        name: 'Fresh Song',
        artists: ['Fresh Artist']
      }])
    });

    const result = await recallFromWebDiscoveryHints({
      hints: [sourcedHint({ kind: 'artist', name: 'Fresh Artist' })],
      ncmClient,
      candidatePool: pool,
      context: context({ currentUserText: '探索 city pop' }),
      queryPlan: null,
      consumeNcmSearch,
      consumePlaylistFetch: vi.fn(() => true),
      limit: 2
    });

    expect(result).toEqual({ summary: 'web hint entity recall added 1 candidates from 1 entities.', problems: [] });
    expect(consumeNcmSearch).toHaveBeenCalledTimes(2);
    expect(pool.list()).toEqual([
      expect.objectContaining({
        id: 'web-track-1',
        sources: ['search'],
        provenance: [{ kind: 'web_hint_recall', source: 'search' }]
      })
    ]);
  });

  it('keeps repeated-artist hints available for downstream Policy evaluation', async () => {
    const ncmClient = ncmClientStub({
      searchArtists: vi.fn(async () => [{ id: 'artist-1', name: 'Repeated Artist' }]),
      getArtistTopSongs: vi.fn(async () => [{
        id: 'repeated-track',
        name: 'Repeated Song',
        artists: ['Repeated Artist']
      }])
    });
    const pool = new CandidatePool();

    const result = await recallFromWebDiscoveryHints({
      hints: [sourcedHint({ kind: 'artist', name: 'Repeated Artist' })],
      ncmClient,
      candidatePool: pool,
      context: context({ currentUserText: '探索 city pop' }),
      queryPlan: null,
      consumeNcmSearch: vi.fn(() => true),
      consumePlaylistFetch: vi.fn(() => true),
      limit: 2
    });

    expect(result).toEqual({
      summary: 'web hint entity recall added 1 candidates from 1 entities.',
      problems: []
    });
    expect(ncmClient.searchArtists).toHaveBeenCalledWith('Repeated Artist', 3);
    expect(pool.get('repeated-track')).toBeDefined();
  });
});

function sourcedHint(overrides: Partial<MusicEntityHint> & { kind: MusicEntityHint['kind']; name: string }): MusicEntityHint {
  return {
    kind: overrides.kind,
    name: overrides.name,
    styles: ['city pop'],
    sourceUrl: 'https://example.com/source',
    sourceTitle: 'source title',
    snippet: 'source snippet',
    confidence: 0.8,
    freshness: 'durable',
    observedAt: '2026-06-26T00:00:00.000Z',
    ...overrides
  } as MusicEntityHint;
}

function ncmClientStub(overrides: Partial<EntityRecallNcmClient> = {}): EntityRecallNcmClient {
  return {
    getLikedSongIds: vi.fn(async () => []),
    getSongDetails: vi.fn(async () => []),
    searchSongs: vi.fn(async () => []),
    getPlaylistDetail: vi.fn(async () => null),
    ...overrides
  };
}

function context(overrides: Partial<MusicAgentContextSummary>): MusicAgentContextSummary {
  return {
    request: 'chat-recommend',
    discoveryMode: 'explore',
    currentUserText: '',
    currentMoment: { localTime: '周五 15:00', daypart: '下午', weather: null },
    activeDirective: '',
    tasteSummary: '',
    recentPreferenceSummary: '',
    recentPlaySignals: '',
    queueStateSummary: '',
    bannedSummary: '',
    ...overrides
  };
}
