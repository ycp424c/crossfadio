import type { Context } from '@deepseek-ai/cordis';
import {
  LlmError,
  createAssistantMessage,
  createUserMessage,
  type GenerateOptions,
  type RequestMessage,
  type TextBlock
} from '@deepseek-ai/dsh-llm';
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent';
import type { LlmClientLike } from '@crossfadio/core/server/agent/compute.js';
import type { LlmCompleteOptions, LlmMessage, LlmResponse } from '@crossfadio/core/server/llm/client.js';
import type { CrossfadioPluginConfig } from './config.js';

export type ModelRole = 'selector' | 'segue' | 'background';

export type ResolvedRoute = {
  provider: string;
  model: string;
  reasoningEffort?: ModelSelection['reasoningEffort'];
};

export async function resolveDshModelRoute(
  ctx: Context,
  config: CrossfadioPluginConfig,
  role: ModelRole,
  preferredAgent?: Agent
): Promise<ResolvedRoute> {
  const configured = selectConfiguredOverride(config, role);
  if (configured.provider && configured.model) {
    return { provider: configured.provider, model: configured.model };
  }

  const fromPreferred = readAgentModelSelection(preferredAgent);
  if (fromPreferred) {
    return {
      provider: configured.provider ?? fromPreferred.provider,
      model: configured.model ?? fromPreferred.model,
      reasoningEffort: fromPreferred.reasoningEffort
    };
  }

  const agents = ctx.get('agents');
  if (agents) {
    for (const liveAgent of agents.list()) {
      const selection = readAgentModelSelection(liveAgent);
      if (selection) {
        return {
          provider: configured.provider ?? selection.provider,
          model: configured.model ?? selection.model,
          reasoningEffort: selection.reasoningEffort
        };
      }
    }
  }

  const agentDefaultModel = ctx.get('agentDefaultModel' as never) as
    | { currentSelection?: () => Partial<ModelSelection> | undefined }
    | undefined;
  const fromDefault = normalizeSelection(agentDefaultModel?.currentSelection?.());
  if (fromDefault) {
    return {
      provider: configured.provider ?? fromDefault.provider,
      model: configured.model ?? fromDefault.model,
      reasoningEffort: fromDefault.reasoningEffort
    };
  }

  const llm = ctx.get('llm');
  if (!llm) {
    throw new Error('DSH llm service is not available');
  }

  const providers = llm.listProviders();
  const candidateProviders = configured.provider
    ? [configured.provider]
    : providers.map((p) => p.id);

  if (candidateProviders.length === 0) {
    throw new Error('DSH has no configured LLM provider');
  }

  if (configured.model) {
    return { provider: candidateProviders[0], model: configured.model };
  }

  for (const targetProvider of candidateProviders) {
    try {
      const models = await llm.listModels(targetProvider);
      const firstModel = models[0]?.id;
      if (firstModel) {
        return { provider: targetProvider, model: firstModel };
      }
    } catch {
      // try next provider
    }
  }

  throw new Error(
    `DSH providers (${candidateProviders.join(', ')}) expose no models; set models.${role}Model in Crossfadio plugin config`
  );
}

function readAgentModelSelection(agent: Agent | undefined): ResolvedRoute | null {
  if (!agent) return null;
  const fromModel = (agent as { model?: { current?: () => Partial<ModelSelection> | undefined } })?.model?.current?.();
  const fromHeader = (
    agent as { session?: { requestHeader?: () => { config?: Partial<ModelSelection> } | undefined } }
  )?.session?.requestHeader?.()?.config;
  const fromOptions = (agent as { options?: Partial<ModelSelection> })?.options;

  return normalizeSelection(fromModel) ?? normalizeSelection(fromHeader) ?? normalizeSelection(fromOptions);
}

function normalizeSelection(sel: Partial<ModelSelection> | undefined): ResolvedRoute | null {
  const provider = typeof sel?.provider === 'string' ? sel.provider.trim() : '';
  const model = typeof sel?.model === 'string' ? sel.model.trim() : '';
  if (!provider || !model) return null;
  return {
    provider,
    model,
    ...(sel?.reasoningEffort !== undefined ? { reasoningEffort: sel.reasoningEffort } : {})
  };
}

function selectConfiguredOverride(
  config: CrossfadioPluginConfig,
  role: ModelRole
): { provider?: string; model?: string } {
  const defaultProvider = config.models.provider?.trim() || undefined;
  switch (role) {
    case 'selector':
      return {
        provider: config.models.selectorProvider?.trim() || defaultProvider,
        model: config.models.selectorModel?.trim() || undefined
      };
    case 'segue':
      return {
        provider: config.models.segueProvider?.trim() || defaultProvider,
        model: config.models.segueModel?.trim() || undefined
      };
    case 'background':
      return {
        provider: config.models.backgroundProvider?.trim() || defaultProvider,
        model: config.models.backgroundModel?.trim() || undefined
      };
  }
}

export type DshLlmAdapterOptions = {
  role: ModelRole;
  preferredAgent?: Agent;
  disableThinking?: boolean;
  purpose?: string;
};

export function createDshLlmAdapter(
  ctx: Context,
  config: CrossfadioPluginConfig,
  options: DshLlmAdapterOptions
): LlmClientLike {
  return {
    async complete(messages: LlmMessage[], opts: LlmCompleteOptions = {}): Promise<LlmResponse> {
      const route = await resolveDshModelRoute(ctx, config, options.role, options.preferredAgent);
      let content = '';
      for await (const delta of streamWithRoute(ctx, route, messages, opts, options)) {
        content += delta;
      }
      return { content, model: route.model };
    },

    async *stream(messages: LlmMessage[], opts: LlmCompleteOptions = {}): AsyncIterable<string> {
      const route = await resolveDshModelRoute(ctx, config, options.role, options.preferredAgent);
      yield* streamWithRoute(ctx, route, messages, opts, options);
    }
  };
}

async function* streamWithRoute(
  ctx: Context,
  route: ResolvedRoute,
  messages: LlmMessage[],
  opts: LlmCompleteOptions,
  adapterOpts: DshLlmAdapterOptions
): AsyncIterable<string> {
  const llm = ctx.get('llm');
  if (!llm) {
    throw new Error('DSH llm service is not available');
  }

  const { system, requestMessages } = mapMessages(messages, route);
  const disableThinking = adapterOpts.disableThinking ?? (opts.thinking?.type === 'disabled');
  const generateOptions: GenerateOptions = {
    provider: route.provider,
    model: route.model,
    messages: requestMessages,
    ...(system ? { system } : {}),
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(!disableThinking && route.reasoningEffort !== undefined
      ? { reasoningEffort: route.reasoningEffort }
      : {})
  };

  for await (const chunk of llm.stream(generateOptions)) {
    if (chunk.type === 'text-delta') {
      if (chunk.text) yield chunk.text;
      continue;
    }
    if (chunk.type === 'finish') {
      if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
        throw LlmError.fromFailure(chunk.reason.failure);
      }
    }
  }
}

function mapMessages(
  messages: LlmMessage[],
  route: ResolvedRoute
): { system?: string; requestMessages: RequestMessage[] } {
  const systemParts: string[] = [];
  const requestMessages: RequestMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content);
      continue;
    }
    const block: TextBlock = { type: 'text', text: msg.content };
    if (msg.role === 'user') {
      requestMessages.push(createUserMessage({
        content: [block],
        source: { kind: 'user' }
      }));
    } else {
      requestMessages.push(createAssistantMessage({
        content: [block],
        source: { provider: route.provider, model: route.model }
      }));
    }
  }

  // Ensure at least one user message exists if caller passed only system messages
  if (requestMessages.length === 0) {
    requestMessages.push(createUserMessage({
      content: [{ type: 'text', text: '' }],
      source: { kind: 'user' }
    }));
  }

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    requestMessages
  };
}
