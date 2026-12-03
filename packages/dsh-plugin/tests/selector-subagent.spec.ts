import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppDataDirOverride } from '@crossfadio/core/server/app-paths.js';
import { closeDb, initDb } from '@crossfadio/core/server/store/db.js';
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
