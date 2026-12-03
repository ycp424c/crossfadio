import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { LlmError } from '@deepseek-ai/dsh-llm';
import { describe, expect, it, vi } from 'vitest';
import { Config } from '../src/plugin/config.js';
import { createDshLlmAdapter, resolveDshModelRoute } from '../src/plugin/llm-adapter.js';

function createMockCtx(options: {
  liveAgents?: Agent[];
  agentDefaultModel?: { provider: string; model: string; reasoningEffort?: string };
  providers?: Array<{ id: string }>;
  models?: Record<string, Array<{ id: string }>>;
  streamImpl?: (opts: Record<string, unknown>) => AsyncIterable<Record<string, unknown>>;
}): Context {
  const map = new Map<string, unknown>();
  map.set('agents', {
    list: () => options.liveAgents ?? []
  });
  if (options.agentDefaultModel) {
    map.set('agentDefaultModel', {
      currentSelection: () => options.agentDefaultModel
    });
  }
  map.set('llm', {
    listProviders: () => options.providers ?? [{ id: 'default-provider' }],
    listModels: async (provider: string) => options.models?.[provider] ?? [{ id: 'default-model' }],
    stream: (opts: Record<string, unknown>) =>
      options.streamImpl
        ? options.streamImpl(opts)
        : (async function* () {
            yield { type: 'text-delta', text: 'hello' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          })()
  });
  return {
    get: (name: string) => map.get(name)
  } as unknown as Context;
}

describe('dsh-llm-adapter', () => {
  it('resolves route priority: role override > preferredAgent > live agent > default provider', async () => {
    const preferredAgent = {
      model: {
        current: () => ({ provider: 'pref-p', model: 'pref-m', reasoningEffort: 'medium' })
      }
    } as unknown as Agent;

    const liveAgent = {
      model: {
        current: () => ({ provider: 'live-p', model: 'live-m', reasoningEffort: 'high' })
      }
    } as unknown as Agent;

    const ctx = createMockCtx({ liveAgents: [liveAgent] });

    // Role override takes precedence
    const overrideConfig = Config({
      models: {
        segueProvider: 'custom-p',
        segueModel: 'custom-fast-m'
      }
    } as never);
    expect(await resolveDshModelRoute(ctx, overrideConfig, 'segue', preferredAgent)).toEqual({
      provider: 'custom-p',
      model: 'custom-fast-m'
    });

    // Preferred agent takes precedence over live agent
    const emptyConfig = Config({} as never);
    expect(await resolveDshModelRoute(ctx, emptyConfig, 'selector', preferredAgent)).toEqual({
      provider: 'pref-p',
      model: 'pref-m',
      reasoningEffort: 'medium'
    });

    // Live agent fallback
    expect(await resolveDshModelRoute(ctx, emptyConfig, 'selector')).toEqual({
      provider: 'live-p',
      model: 'live-m',
      reasoningEffort: 'high'
    });

    // Default provider/model fallback
    const bareCtx = createMockCtx({ liveAgents: [] });
    expect(await resolveDshModelRoute(bareCtx, emptyConfig, 'background')).toEqual({
      provider: 'default-provider',
      model: 'default-model'
    });

    // DSH 0.2.1-rc.5 agent.options (without .model) and agentDefaultModel fallback
    const v021Agent = { options: { provider: 'v21-p', model: 'v21-m' } } as unknown as Agent;
    const v021Ctx = createMockCtx({ liveAgents: [v021Agent] });
    expect(await resolveDshModelRoute(v021Ctx, emptyConfig, 'selector')).toEqual({
      provider: 'v21-p',
      model: 'v21-m'
    });

    const defaultModelCtx = createMockCtx({
      liveAgents: [],
      agentDefaultModel: { provider: 'future-fab', model: 'DeepSeek-V4.1-Flash', reasoningEffort: 'max' }
    });
    expect(await resolveDshModelRoute(defaultModelCtx, emptyConfig, 'selector')).toEqual({
      provider: 'future-fab',
      model: 'DeepSeek-V4.1-Flash',
      reasoningEffort: 'max'
    });
  });

  it('omits reasoningEffort when disableThinking is true and streams text deltas', async () => {
    const capturedOpts: Array<Record<string, unknown>> = [];
    const liveAgent = {
      model: {
        current: () => ({ provider: 'p1', model: 'm1', reasoningEffort: 'high' })
      }
    } as unknown as Agent;

    const ctx = createMockCtx({
      liveAgents: [liveAgent],
      async *streamImpl(opts) {
        capturedOpts.push(opts);
        yield { type: 'text-delta', text: '接下来' };
        yield { type: 'text-delta', text: '听这首' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    });

    const adapter = createDshLlmAdapter(ctx, Config({} as never), {
      role: 'segue',
      disableThinking: true
    });

    const result = await adapter.complete([
      { role: 'system', content: '你是电台DJ' },
      { role: 'user', content: '生成串场词' }
    ]);

    expect(result.content).toBe('接下来听这首');
    expect(result.model).toBe('m1');
    expect(capturedOpts[0]?.system).toBe('你是电台DJ');
    expect('reasoningEffort' in (capturedOpts[0] ?? {})).toBe(false);
  });

  it('throws LlmError when stream terminates with error failure', async () => {
    const ctx = createMockCtx({
      async *streamImpl() {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'PROVIDER_ERROR', message: 'rate limit', retryable: true }
          }
        };
      }
    });

    const adapter = createDshLlmAdapter(ctx, Config({} as never), { role: 'background' });
    await expect(adapter.complete([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(LlmError);
  });
});
