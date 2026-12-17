import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppDataDirOverride } from '@crossfadio/core/server/app-paths.js';
import { closeDb, initDb } from '@crossfadio/core/server/store/db.js';
import { deletePref, setPref } from '@crossfadio/core/server/store/prefs.js';
import { buildSourceReservoirIdentity, recordSourceReservoirFetch } from '@crossfadio/core/server/store/source-reservoir.js';
import type { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { Config } from '../src/plugin/config.js';
import { createDshMusicAgentFactory } from '../src/plugin/dsh-agents/selector-subagent.js';

describe('DSH selector-subagent', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-selector-test-'));
    setAppDataDirOverride(tempDir);
    initDb({ dbPath: path.join(tempDir, 'crossfadio.sqlite') });
  });

  afterEach(() => {
    closeDb();
    setAppDataDirOverride(null);
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function createMockNcmClient(): NcmClient {
    const tracks = [
      { id: 1001, name: 'Midnight Pretenders', artists: ['Tomoko Aran'], durationMs: 240_000, coverImgUrl: null },
      { id: 1002, name: 'Plastic Love', artists: ['Mariya Takeuchi'], durationMs: 290_000, coverImgUrl: null },
      { id: 1003, name: 'Stay With Me', artists: ['Miki Matsubara'], durationMs: 310_000, coverImgUrl: null }
    ];
    return {
      getLikedSongIds: async () => tracks.map((t) => String(t.id)),
      getSongDetails: async (ids: string[]) => tracks.filter((t) => ids.includes(String(t.id))),
      searchSongs: async () => tracks.map((t) => ({ id: t.id, name: t.name, artists: t.artists })),
      getPlaylistDetail: async () => null,
      getLyric: async () => null,
      getSongWikiSummary: async () => null
    } as unknown as NcmClient;
  }

  it('creates isolated subagent with allow:[], 5 scoped tools, concludes turn on commit, and always disposes', async () => {
    const restrictedFilters: unknown[] = [];
    const registeredTools: ToolDefinition[] = [];
    const completePromptFlags: Array<{ name: string; complete?: boolean }> = [];
    const preExecListeners: Array<(exec: unknown, next: () => Promise<unknown>) => Promise<unknown>> = [];
    let concludeTurnCalled = false;
    let disposeCount = 0;

    const agentsMock = {
      list: () => [],
      create: vi.fn(async (opts: { setup?: (agentCtx: unknown, agent: unknown) => Promise<void> | void }) => {
        const fakeAgentCtx = {
          tools: {
            restrict(filter: unknown) {
              restrictedFilters.push(filter);
              return () => {};
            },
            register(def: ToolDefinition) {
              registeredTools.push(def);
              return () => {};
            }
          },
          systemPrompt: {
            section(spec: { name: string; complete?: boolean }) {
              completePromptFlags.push({ name: spec.name, complete: spec.complete });
              return () => {};
            }
          },
          on(event: string, fn: (exec: unknown, next: () => Promise<unknown>) => Promise<unknown>) {
            if (event === 'tools/pre-execute') preExecListeners.push(fn);
            return () => {};
          }
        };
        await opts.setup?.(fakeAgentCtx, {});

        return {
          agent: {
            followup: vi.fn(),
            cancel: vi.fn(),
            async whenIdle() {
              // Simulate the subagent calling inspect_pool then commit_picks
              const inspectTool = registeredTools.find((t) => t.name === 'selector_inspect_pool')!;
              const commitTool = registeredTools.find((t) => t.name === 'selector_commit_picks')!;
              const poolView = (await inspectTool.execute({ limit: 5 }, {
                signal: new AbortController().signal,
                concludeTurn() {}
              } as never)) as { candidates: Array<{ id: string }> };

              const firstId = poolView.candidates[0]?.id ?? '1001';
              await commitTool.execute(
                {
                  picks: [{ id: firstId, reason: '深夜城市氛围非常契合' }],
                  say: '为你选了一首深夜质感曲目'
                },
                {
                  signal: new AbortController().signal,
                  concludeTurn() {
                    concludeTurnCalled = true;
                  }
                } as never
              );

              // Also assert budget guard allows within budget and denies after 14 calls
              for (let i = 0; i < 14; i += 1) {
                const dec = await preExecListeners[0]({}, async () => ({ kind: 'allow' }));
                expect(dec).toEqual({ kind: 'allow' });
              }
              const overBudget = await preExecListeners[0]({}, async () => ({ kind: 'allow' })) as { kind: string };
              expect(overBudget.kind).toBe('deny');
            }
          },
          async dispose() {
            disposeCount += 1;
          }
        };
      })
    };

    const ctx = {
      get: (name: string) => {
        if (name === 'agents') return agentsMock;
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'deepseek' }],
            listModels: async () => [{ id: 'deepseek-chat' }]
          };
        }
        return undefined;
      }
    } as unknown as Context;

    const factory = createDshMusicAgentFactory(ctx, Config({ lyricsSelectionMode: 'off' } as never));
    const output = await factory().pickNext({
      userId: 'ncm-user-1',
      ncmClient: createMockNcmClient(),
      targetPickCount: 2
    });

    expect(agentsMock.create).toHaveBeenCalledTimes(1);
    expect(restrictedFilters).toEqual([{ allow: [] }]);
    expect(completePromptFlags).toEqual([{ name: 'crossfadio-selector', complete: true }]);
    expect(registeredTools.map((t) => t.name)).toEqual([
      'selector_inspect_pool',
      'selector_search_ncm',
      'selector_fetch_track_details',
      'selector_check_eligibility',
      'selector_commit_picks'
    ]);
    expect(concludeTurnCalled).toBe(true);
    expect(disposeCount).toBe(1);
    expect(output.status).toBe('ok');
    expect(output.picks.length).toBeGreaterThanOrEqual(1);
  });

  function directiveRun(ncmClient: NcmClient, run: (call: (name: string, args: object) => Promise<unknown>) => Promise<void>) {
    const userId = 'directive-user';
    setPref(userId, 'queue.activeDirective', {
      text: '你选带点city pop吧，不要最热门那种，稍微冷门一丢丢的',
      expiresAt: new Date(Date.now() + 3600_000).toISOString()
    });
    const tools = new Map<string, ToolDefinition>();
    const agents = {
      list: () => [],
      async create(opts: { setup: (ctx: unknown) => void }) {
        opts.setup({
          tools: { restrict() {}, register(tool: ToolDefinition) { tools.set(tool.name, tool); } },
          systemPrompt: { section() {} },
          on() {}
        });
        return {
          agent: {
            followup() {}, cancel() {},
            whenIdle: () => run(async (name, args) => tools.get(name)!.execute(args as never, {
              signal: new AbortController().signal, concludeTurn() {}
            } as never))
          },
          async dispose() {}
        };
      }
    };
    const ctx = { get: (name: string) => name === 'agents' ? agents : undefined } as unknown as Context;
    const config = Config({ lyricsSelectionMode: 'off', models: { selectorProvider: 'test', selectorModel: 'test' } } as never);
    return createDshMusicAgentFactory(ctx, config)().pickNext({ userId, ncmClient, targetPickCount: 2 });
  }

  it('searches style playlists before filling a 60-song pool, exposes evidence and heat, and keeps partial commits', async () => {
    for (const offset of [0, 30]) {
      recordSourceReservoirFetch({
        userId: 'directive-user', runId: 'earlier',
        identity: buildSourceReservoirIdentity({ sourceKind: 'playlist', sourceRef: String(100 + offset) }),
        displayName: '粤语男声', candidateSource: 'playlist', provenanceKind: 'playlist',
        tracks: Array.from({ length: 30 }, (_, i) => ({
          id: 5000 + offset + i, name: '旧歌' + (offset + i), artists: ['旧歌手']
        }))
      });
    }
    const client = createMockNcmClient();
    const search = vi.fn(async () => [{ id: 99, name: 'City Pop 夜行', trackCount: 2 }]);
    const details = vi.fn(async () => ({
      name: 'City Pop 夜行',
      tracks: [
        { id: 801, name: '夜行', artists: ['甲'] },
        { id: 802, name: '日出', artists: ['乙'] }
      ]
    }));
    Object.assign(client, {
      searchPlaylists: search, getPlaylistDetail: details,
      getSongDetails: async () => [
        { id: 801, qualitySignals: { popularity: 65 } },
        { id: 802, qualitySignals: { popularity: 100 } }
      ]
    });
    const pools: unknown[] = [];
    const output = await directiveRun(client, async (call) => {
      pools.push(await call('selector_inspect_pool', {}));
      await call('selector_search_ncm', { queries: ['city pop 冷门'] });
      pools.push(await call('selector_inspect_pool', {}));
      await call('selector_commit_picks', { picks: [{ id: '801', reason: '主题歌单中热度适中的曲目' }], say: '只选一首' });
    });
    expect(search).toHaveBeenCalledWith('city pop 冷门', expect.any(Number));
    expect(pools[0]).toMatchObject({ totalPoolSize: 0 });
    expect(pools[1]).toMatchObject({
      totalPoolSize: 2,
      candidates: expect.arrayContaining([
        expect.objectContaining({ id: '801', popularity: 65, evidence: [expect.stringContaining('City Pop 夜行')] }),
        expect.objectContaining({ id: '802', popularity: 100 })
      ])
    });
    expect(output.picks.map(p => p.id)).toEqual(['801']);

    // The same playlist is inside the 120-minute reuse window on the next refill.
    const next = await directiveRun(client, async (call) => {
      await call('selector_search_ncm', { queries: ['City Pop'] });
      await call('selector_inspect_pool', {});
    });
    expect(details).toHaveBeenCalledTimes(1);
    expect(next.candidateScoreTable).toHaveLength(2);
    expect(next.status).toBe('empty_pool');
    expect(next.picks).toEqual([]);
  });

  it('keeps exact track search available under a directive and never backfills after failure', async () => {
    const client = createMockNcmClient();
    const search = vi.spyOn(client, 'searchSongs');
    const liked = vi.spyOn(client, 'getLikedSongIds');
    const output = await directiveRun(client, async (call) => {
      await call('selector_search_ncm', { queries: ['Tomoko Aran Midnight Pretenders'] });
      throw new Error('simulated failure');
    });
    expect(search).toHaveBeenCalledWith('Tomoko Aran Midnight Pretenders', expect.any(Number));
    expect(liked).not.toHaveBeenCalled();
    expect(output.status).toBe('empty_pool');
    expect(output.picks).toEqual([]);
  });

  it('requires inspection and drops the old batch when the directive is cleared mid-selection', async () => {
    const attempts: unknown[] = [];
    const output = await directiveRun(createMockNcmClient(), async (call) => {
      const batch = { picks: [{ id: '1001', reason: '主题匹配' }], say: '已选择' };
      await call('selector_search_ncm', { kind: 'track', queries: ['Midnight Pretenders Tomoko Aran'] });
      attempts.push(await call('selector_commit_picks', batch));
      await call('selector_inspect_pool', {});
      attempts.push(await call('selector_commit_picks', batch));
      deletePref('directive-user', 'queue.activeDirective');
    });
    expect(attempts).toMatchObject([{ accepted: false }, { accepted: true }]);
    expect(output.status).toBe('aborted');
    expect(output.picks).toEqual([]);
  });

  it('deterministically backfills picks and still disposes if subagent throws', async () => {
    let disposeCount = 0;
    const ctx = {
      get: (name: string) => {
        if (name === 'agents') {
          return {
            list: () => [],
            create: vi.fn(async (opts: { setup?: (agentCtx: unknown, agent: unknown) => Promise<void> | void }) => {
              await opts.setup?.(
                {
                  tools: { restrict: () => () => {}, register: () => () => {} },
                  systemPrompt: { section: () => () => {} },
                  on: () => () => {}
                },
                {}
              );
              return {
                agent: {
                  followup: vi.fn(),
                  cancel: vi.fn(),
                  async whenIdle() {
                    throw new Error('simulated model failure');
                  }
                },
                async dispose() {
                  disposeCount += 1;
                }
              };
            })
          };
        }
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'deepseek' }],
            listModels: async () => [{ id: 'deepseek-chat' }]
          };
        }
        return undefined;
      }
    } as unknown as Context;

    const factory = createDshMusicAgentFactory(ctx, Config({ lyricsSelectionMode: 'off' } as never));
    const output = await factory().pickNext({
      userId: 'ncm-user-2',
      ncmClient: createMockNcmClient(),
      targetPickCount: 2
    });

    expect(disposeCount).toBe(1);
    expect(output.status).toBe('ok');
    expect(output.picks.length).toBe(2);
  });
});
