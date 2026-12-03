import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-host-webserver';
import type {} from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type {} from '@deepseek-ai/dsh-tools';
import { setAppDataDirOverride } from '@crossfadio/core/server/app-paths.js';
import { setPluginRuntimeConfig } from '@crossfadio/core/server/config.js';
import { closeDb, initDb } from '@crossfadio/core/server/store/db.js';
import { Config, type CrossfadioPluginConfig } from './config.js';
import { registerCrossfadioPromptSection } from './dsh-prompt.js';
import { createCrossfadioTools } from './dsh-tools/dj-tools.js';
import { loadOrCreateLocalSecret, LocalNcmSessionManager } from './local-session.js';
import { CrossfadioService } from './service.js';
import { registerCrossfadioWebRoutes } from './web-server.js';

export { Config, type CrossfadioPluginConfig } from './config.js';
export { CrossfadioService } from './service.js';
export { createCrossfadioTools, CROSSFADIO_TOOL_NAMES } from './dsh-tools/dj-tools.js';
export { createCrossfadioWebHandler } from './web-server.js';
export { createDshLlmAdapter, resolveDshModelRoute } from './llm-adapter.js';
export { LocalNcmSessionManager, loadOrCreateLocalSecret } from './local-session.js';
export { createDshMusicAgentFactory } from './dsh-agents/selector-subagent.js';
export { CrossfadioSegueService } from './dsh-agents/segue-service.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    crossfadio: CrossfadioService;
  }
}

export const name = 'crossfadio';
export const inject = ['llm', 'tools', 'agents', 'systemPrompt', 'webServer'] as const;

export function apply(ctx: Context, rawConfig: Partial<CrossfadioPluginConfig> = {}): void {
  const config = Config(rawConfig as CrossfadioPluginConfig);
  const dataDir = path.resolve(config.dataDir);
  const resolvedConfig: CrossfadioPluginConfig = { ...config, dataDir };

  setAppDataDirOverride(dataDir);
  setPluginRuntimeConfig({
    jwtSecret: loadOrCreateLocalSecret(dataDir),
    lyricsSelectionMode: resolvedConfig.lyricsSelectionMode,
    tts: {
      provider: resolvedConfig.tts.provider,
      baseUrl: resolvedConfig.tts.baseUrl ?? null,
      apiKey: resolvedConfig.tts.apiKey ?? null,
      secretId: resolvedConfig.tts.secretId ?? null,
      secretKey: resolvedConfig.tts.secretKey ?? null,
      voiceDefault: resolvedConfig.tts.voiceDefault ?? null,
      model: resolvedConfig.tts.model ?? null
    },
    embedding: resolvedConfig.embedding.enabled
      ? {
          baseUrl: resolvedConfig.embedding.baseUrl,
          apiKey: resolvedConfig.embedding.apiKey ?? '',
          model: resolvedConfig.embedding.model,
          dimensions: resolvedConfig.embedding.dimensions,
          sendDimensions: resolvedConfig.embedding.sendDimensions
        }
      : null
  });

  initDb({ dbPath: path.join(dataDir, 'crossfadio.sqlite') });

  const service = new CrossfadioService(ctx, resolvedConfig);
  ctx.provide('crossfadio', service);

  const tools = ctx.get('tools');
  const unregisterTools = tools ? createCrossfadioTools(service).map((tool) => tools.register(tool)) : [];
  const unregisterPrompt = registerCrossfadioPromptSection(ctx);
  const unregisterWebRoutes = registerCrossfadioWebRoutes(ctx, service);

  const unregisterInboxListener = ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (agent.session.header.origin === 'subagent') return;
    if (message.source?.kind !== 'user') return;
    const text = message.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (!text) return;
    void service.ingestChatMessage(text);
  });

  ctx.effect(() => () => {
    unregisterInboxListener();
    unregisterWebRoutes();
    unregisterPrompt();
    for (const disposeTool of unregisterTools) {
      disposeTool();
    }
    void service.dispose();
    closeDb();
    setAppDataDirOverride(null);
  });
}
