import path from 'node:path';
import os from 'node:os';
import Schema from '@deepseek-ai/schemastery';
import type { TtsProvider } from '@crossfadio/core/server/config.js';
import type { LyricsSelectionMode } from '@crossfadio/core/server/music-agent/track-understanding.js';

export interface CrossfadioPluginConfig {
  dataDir: string;
  routePrefix: string;
  lyricsSelectionMode: LyricsSelectionMode;
  ncm: {
    autoStart: boolean;
    port: number;
    baseUrl?: string;
    command?: string;
    args?: string[];
  };
  tts: {
    enabled: boolean;
    provider: TtsProvider;
    baseUrl?: string;
    apiKey?: string;
    secretId?: string;
    secretKey?: string;
    voiceDefault?: string;
    model?: string;
  };
  embedding: {
    enabled: boolean;
    baseUrl: string;
    apiKey?: string;
    model: string;
    dimensions: number;
    sendDimensions: boolean;
  };
  models: {
    provider?: string;
    selectorProvider?: string;
    selectorModel?: string;
    segueProvider?: string;
    segueModel?: string;
    backgroundProvider?: string;
    backgroundModel?: string;
  };
}

export function defaultPluginDataDir(): string {
  return path.join(os.homedir(), '.crossfadio-dsh');
}

export const Config: Schema<CrossfadioPluginConfig> = Schema.object({
  dataDir: Schema.string().default(defaultPluginDataDir()).description('Crossfadio 数据目录（SQLite、TTS 缓存与本地账号密钥）'),
  routePrefix: Schema.string().default('/api/crossfadio').description('挂载到 DSH WebServer 的 HTTP/SSE 路由前缀'),
  lyricsSelectionMode: Schema.union(['off', 'shadow', 'enforce_fit', 'enforce_all'] as const)
    .default('enforce_fit')
    .description('歌词与语义理解在选歌时的应用模式'),
  ncm: Schema.object({
    autoStart: Schema.boolean().default(true).description('是否随插件自动拉起本地 NeteaseCloudMusicApi 子进程'),
    port: Schema.natural().default(3000).description('本地 NeteaseCloudMusicApi 监听端口'),
    baseUrl: Schema.string().description('外部 NeteaseCloudMusicApi 地址（关闭 autoStart 时使用）'),
    command: Schema.string().description('自定义 NeteaseCloudMusicApi 启动命令'),
    args: Schema.array(Schema.string()).description('自定义 NeteaseCloudMusicApi 启动参数')
  }).default({ autoStart: true, port: 3000 }),
  tts: Schema.object({
    enabled: Schema.boolean().default(false).description('是否启用 AI DJ 串场语音合成（未启用时自动降级为纯文本串场字幕）'),
    provider: Schema.union(['aliyun-qwen', 'openai-compatible', 'tencent-cloud'] as const)
      .default('aliyun-qwen')
      .description('TTS 服务提供商'),
    baseUrl: Schema.string().description('TTS API Base URL'),
    apiKey: Schema.string().role('secret').description('TTS API Key'),
    secretId: Schema.string().role('secret').description('腾讯云 CAM SecretId'),
    secretKey: Schema.string().role('secret').description('腾讯云 CAM SecretKey'),
    voiceDefault: Schema.string().description('默认 TTS 音色'),
    model: Schema.string().description('TTS 模型名称')
  }).default({ enabled: false, provider: 'aliyun-qwen' }),
  embedding: Schema.object({
    enabled: Schema.boolean().default(false).description('是否启用语义实体向量召回'),
    baseUrl: Schema.string()
      .default('https://dashscope.aliyuncs.com/compatible-mode/v1')
      .description('Embedding API Base URL'),
    apiKey: Schema.string().role('secret').description('Embedding API Key'),
    model: Schema.string().default('text-embedding-v4').description('Embedding 模型名'),
    dimensions: Schema.natural().default(1024).description('Embedding 向量维度'),
    sendDimensions: Schema.boolean().default(true).description('是否在请求中发送 dimensions 字段')
  }).default({
    enabled: false,
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'text-embedding-v4',
    dimensions: 1024,
    sendDimensions: true
  }),
  models: Schema.object({
    provider: Schema.string().description('默认覆盖的 DSH Provider 路由名（留空则自动跟随 DSH 活跃会话/默认路由）'),
    selectorProvider: Schema.string().description('选歌 Subagent 使用的 Provider'),
    selectorModel: Schema.string().description('选歌 Subagent 使用的 Model'),
    segueProvider: Schema.string().description('串场词生成使用的 Provider（建议低延迟快模型）'),
    segueModel: Schema.string().description('串场词生成使用的 Model'),
    backgroundProvider: Schema.string().description('后台任务（叙述/偏好提取/品味分析/每日主题）Provider'),
    backgroundModel: Schema.string().description('后台任务 Model')
  }).default({})
});
