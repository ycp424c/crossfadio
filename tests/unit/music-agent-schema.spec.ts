import { describe, expect, it } from 'vitest';
import {
  candidateProvenanceKindSchema,
  candidateSourceSchema,
  finalPickDiagnosticsSchema,
  musicAgentLoopOutputSchema,
  musicAgentToolNameSchema,
  musicEntityHintSchema,
  musicCandidateSchema,
  musicCandidateScoresSchema,
  musicAgentFinalOutputSchema,
  musicAgentFinalPickOutputSchema,
  musicAgentRunOutputSchema,
  queryPlanSchema,
  queryFunnelEntrySchema,
  webMusicDiscoveryInputSchema
} from '@crossfadio/core/server/music-agent/schema.js';

describe('music-agent schema', () => {
  it('accepts all first-version tool names', () => {
    expect(musicAgentToolNameSchema.parse('get_context_summary')).toBe('get_context_summary');
    expect(musicAgentToolNameSchema.parse('get_music_knowledge')).toBe('get_music_knowledge');
    expect(musicAgentToolNameSchema.parse('get_trend_context')).toBe('get_trend_context');
    expect(musicAgentToolNameSchema.parse('expand_queries')).toBe('expand_queries');
    expect(musicAgentToolNameSchema.parse('recall_from_liked')).toBe('recall_from_liked');
    expect(musicAgentToolNameSchema.parse('recall_from_playlists')).toBe('recall_from_playlists');
    expect(musicAgentToolNameSchema.parse('recall_from_ncm_search')).toBe('recall_from_ncm_search');
    expect(musicAgentToolNameSchema.parse('recall_from_entities')).toBe('recall_from_entities');
    expect(musicAgentToolNameSchema.parse('recall_from_trending')).toBe('recall_from_trending');
    expect(musicAgentToolNameSchema.parse('recall_from_style_expansion')).toBe('recall_from_style_expansion');
    expect(musicAgentToolNameSchema.parse('recall_auto_fill_mix')).toBe('recall_auto_fill_mix');
    expect(musicAgentToolNameSchema.parse('web_music_discovery')).toBe('web_music_discovery');
    expect(musicAgentToolNameSchema.parse('rank_candidates')).toBe('rank_candidates');
    expect(musicAgentToolNameSchema.parse('diversify_candidates')).toBe('diversify_candidates');
    expect(musicAgentToolNameSchema.parse('finalize_pick')).toBe('finalize_pick');
  });

  it('rejects unknown tools', () => {
    expect(() => musicAgentToolNameSchema.parse('write_database')).toThrow();
  });

  it('accepts trend as a candidate source', () => {
    expect(candidateSourceSchema.parse('trend')).toBe('trend');
    expect(candidateProvenanceKindSchema.parse('web_hint_recall')).toBe('web_hint_recall');
  });

  it('rejects removed plan recall names and sources', () => {
    expect(() => musicAgentToolNameSchema.parse('recall_from_plan_segment')).toThrow();
    expect(() => candidateSourceSchema.parse('plan')).toThrow();
    expect(() => candidateProvenanceKindSchema.parse('plan')).toThrow();
  });

  it('validates a candidate with sources, evidence, and scores', () => {
    const candidate = musicCandidateSchema.parse({
      id: '101',
      name: 'Soft Song',
      artist: 'Singer',
      sources: ['liked', 'trend'],
      provenance: [
        { kind: 'liked', source: 'liked' },
        { kind: 'trend_recall', source: 'trend' }
      ],
      evidence: ['用户红心歌曲', '近期热搜关联'],
      scores: {
        intentMatch: 0.8,
        tasteMatch: 0.7,
        timeFit: 0.6,
        contextFit: 0.5,
        novelty: 0.4,
        sourceConfidence: 0.7
      }
    });

    expect(candidate.id).toBe('101');
    expect(candidate.sources).toContain('trend');
    expect(candidate.provenance?.map((item) => item.kind)).toEqual(['liked', 'trend_recall']);
  });

  it('rejects removed universal penalty fields in candidate scores', () => {
    expect(musicCandidateScoresSchema.safeParse({
      intentMatch: 0.8,
      tasteMatch: 0.7,
      timeFit: 0.6,
      contextFit: 0.5,
      novelty: 0.4,
      sourceConfidence: 0.7,
      recentPenalty: 0.2
    }).success).toBe(false);
  });

  it('validates tool_call and final loop outputs', () => {
    expect(musicAgentLoopOutputSchema.parse({
      type: 'tool_call',
      tool: 'rank_candidates',
      input: { limit: 20 }
    }).type).toBe('tool_call');

    const output = musicAgentLoopOutputSchema.parse({
      type: 'final',
      say: '这两首更适合现在的下午状态。',
      picks: [{ id: '101', reason: '女声且能量适中', source: 'trend' }],
      rejected: [{ id: '202', reason: '最近刚播过同艺人' }]
    });

    expect(output.type).toBe('final');
  });

  it('rejects primitive tool_call input', () => {
    expect(() => musicAgentLoopOutputSchema.parse({
      type: 'tool_call',
      tool: 'rank_candidates',
      input: 20
    })).toThrow();
  });

  it('accepts final loop output with empty picks so auto-fill can backfill', () => {
    const output = musicAgentLoopOutputSchema.parse({
      type: 'final',
      say: '这首更适合现在的下午状态。',
      picks: []
    });

    expect(output.type).toBe('final');
    expect(output.picks).toEqual([]);
  });

  it('validates final pick diagnostics for production logs', () => {
    const diagnostics = finalPickDiagnosticsSchema.parse({
      targetPickCount: 5,
      rawPickCount: 5,
      eligiblePickCount: 5,
      acceptedPickCount: 3,
      droppedPickCount: 2,
      titleMotifDroppedCount: 2,
      rankedBackfillCount: 0,
      rejectedPickCount: 1
    });

    expect(diagnostics.droppedPickCount).toBe(2);
    expect(diagnostics).toMatchObject({
      semanticConflictDroppedCount: 0,
      qualityDroppedCount: 0,
      unassessedDroppedCount: 0,
      assessmentValidationFailureCount: 0
    });
  });

  it('accepts strict track assessments on final picks and defaults them to empty', () => {
    const withoutAssessments = musicAgentFinalPickOutputSchema.parse({
      type: 'final',
      say: '更适合现在的状态。',
      picks: [{ id: '101', reason: '轻柔', source: 'liked' }]
    });
    const withAssessments = musicAgentFinalPickOutputSchema.parse({
      type: 'final',
      say: '更适合现在的状态。',
      picks: [{ id: '101', reason: '轻柔', source: 'liked' }],
      assessments: [{
        id: '101',
        profile: {
          genres: ['ambient'], moods: ['calm'], energy: 'low', aggression: 'low',
          vocalIntensity: 'low', lyricThemes: [], language: 'instrumental'
        },
        confidence: {
          genres: 0.9, moods: 0.9, energy: 0.9, aggression: 0.9,
          vocalIntensity: 0.9, lyricThemes: 0, language: 0.8
        },
        evidence: [{ claim: 'genre=ambient', source: 'wiki_tag' }]
      }]
    });

    expect(withoutAssessments.assessments).toEqual([]);
    expect(withAssessments.assessments[0].profile.genres).toEqual(['ambient']);
  });

  it('rejects invalid or non-strict final-pick assessments', () => {
    expect(() => musicAgentFinalPickOutputSchema.parse({
      type: 'final',
      say: '更适合现在的状态。',
      picks: [{ id: '101', reason: '轻柔', source: 'liked' }],
      assessments: [{
        id: '101',
        profile: {
          genres: [], moods: [], energy: 'extreme', aggression: 'low',
          vocalIntensity: 'low', lyricThemes: [], language: 'unknown'
        },
        confidence: {
          genres: 0, moods: 0, energy: 1.1, aggression: 0,
          vocalIntensity: 0, lyricThemes: 0, language: 0
        },
        evidence: [],
        unexpected: true
      }]
    })).toThrow();
  });

  it('validates query funnel entries for search diagnostics', () => {
    const entry = queryFunnelEntrySchema.parse({
      query: '天空 女声',
      normalizedQuery: '天空 女声',
      source: 'search',
      searchedCount: 1,
      resultCount: 6,
      addedCount: 3,
      selectedCount: 1,
      scoreMultiplier: 0.92,
      repeatPenalty: 0.12,
      selectionRate: 0.33
    });

    expect(entry.query).toBe('天空 女声');
    expect(entry.selectedCount).toBe(1);
  });

  it('separates exact track queries from semantic discovery hints in query plans', () => {
    const plan = queryPlanSchema.parse({
      exactTrackQueries: ['Candy 具島直子'],
      artistAnchors: ['具島直子'],
      playlistQueries: ['city pop 女声'],
      styleHints: ['city pop'],
      listeningConstraints: ['下午', '中低能量']
    });

    expect(plan.exactTrackQueries).toEqual(['Candy 具島直子']);
    expect(plan.artistAnchors).toEqual(['具島直子']);
    expect(plan.albumAnchors).toEqual([]);
    expect(plan.playlistQueries).toEqual(['city pop 女声']);
    expect(plan.styleHints).toEqual(['city pop']);
    expect(plan.listeningConstraints).toEqual(['下午', '中低能量']);
    expect(plan.intentQueries).toEqual([]);
  });

  it('validates web music discovery inputs and sourced entity hints', () => {
    const input = webMusicDiscoveryInputSchema.parse({
      intent: '探索几首类似 Saint Etienne 的轻快女声',
      focus: 'similar_tracks',
      anchors: [{ type: 'artist', name: 'Saint Etienne' }],
      locale: 'global',
      freshness: 'recent',
      maxHints: 4
    });
    const hint = musicEntityHintSchema.parse({
      kind: 'track',
      name: 'Nothing Can Stop Us',
      artist: 'Saint Etienne',
      styles: ['indie pop'],
      sourceUrl: 'https://example.com/scene',
      sourceTitle: 'Scene note',
      snippet: 'A sourced note that names the track and artist.',
      confidence: 0.82,
      freshness: 'fresh',
      observedAt: '2026-06-15T08:00:00.000Z'
    });

    expect(input.focus).toBe('similar_tracks');
    expect(input.maxHints).toBe(4);
    expect(hint.kind).toBe('track');
    expect(hint.sourceUrl).toBe('https://example.com/scene');
  });

  it('validates final MusicAgent output', () => {
    const finalOutput = musicAgentFinalOutputSchema.parse({
      mode: 'pick_next',
      say: '补两首轻一点的。',
      picks: [{ id: '101', name: 'Soft Song', artist: 'Singer', reason: '符合下午低能量', source: 'liked' }],
      rejected: [],
      queryFunnel: [{
        query: '天空 女声',
        normalizedQuery: '天空 女声',
        source: 'search',
        searchedCount: 1,
        resultCount: 6,
        addedCount: 3,
        selectedCount: 1,
        scoreMultiplier: 0.92,
        repeatPenalty: 0.12,
        selectionRate: 0.33
      }],
      trace: [{ step: 1, thoughtSummary: '需要女声候选', candidateCount: 1, elapsedMs: 20 }]
    });

    expect(finalOutput.mode).toBe('pick_next');
    expect(finalOutput.picks[0].source).toBe('liked');
    expect(finalOutput.queryFunnel[0].selectedCount).toBe(1);
  });

  it('rejects final MusicAgent output with empty say', () => {
    expect(() => musicAgentFinalOutputSchema.parse({
      mode: 'pick_next',
      say: '',
      picks: [{ id: '101', name: 'Soft Song', artist: 'Singer', reason: '符合下午低能量', source: 'liked' }]
    })).toThrow();
  });

  it('rejects final MusicAgent output with empty picks', () => {
    expect(() => musicAgentFinalOutputSchema.parse({
      mode: 'pick_next',
      say: '补一首轻一点的。',
      picks: []
    })).toThrow();
  });

  it('accepts aborted run output with empty picks', () => {
    const output = musicAgentRunOutputSchema.parse({
      status: 'aborted',
      mode: 'pick_next',
      say: 'aborted: cancelled',
      picks: [],
      trace: []
    });

    expect(output.status).toBe('aborted');
    expect(output.picks).toEqual([]);
  });

  it('accepts ok run output with non-empty picks', () => {
    const output = musicAgentRunOutputSchema.parse({
      status: 'ok',
      mode: 'pick_next',
      say: '补一首轻一点的。',
      picks: [{ id: '101', name: 'Soft Song', artist: 'Singer', reason: '符合下午低能量', source: 'liked' }],
      rejected: [],
      finalPickDiagnostics: {
        targetPickCount: 2,
        rawPickCount: 1,
        eligiblePickCount: 1,
        acceptedPickCount: 1,
        droppedPickCount: 0,
        titleMotifDroppedCount: 0,
        rankedBackfillCount: 0,
        rejectedPickCount: 0
      },
      trace: []
    });

    expect(output.status).toBe('ok');
    expect(output.picks[0].id).toBe('101');
    expect(output.finalPickDiagnostics?.rawPickCount).toBe(1);
  });

  it('rejects ok run output with empty picks', () => {
    expect(() => musicAgentRunOutputSchema.parse({
      status: 'ok',
      mode: 'pick_next',
      say: '补一首轻一点的。',
      picks: []
    })).toThrow();
  });
});
