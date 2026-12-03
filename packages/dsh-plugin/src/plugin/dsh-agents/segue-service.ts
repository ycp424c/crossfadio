import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Track } from '@crossfadio/core/server/agent/schema.js';
import { generateSegue } from '@crossfadio/core/server/dj-agent/segue.js';
import { beginForegroundLlmWork } from '@crossfadio/core/server/llm/foreground-activity.js';
import { getLogger } from '@crossfadio/core/server/logger.js';
import type { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { getTtsCacheDir } from '@crossfadio/core/server/tts/cache.js';
import { TENCENT_TTS_MAX_INPUT_UNITS, TtsClient, type TtsConfig } from '@crossfadio/core/server/tts/client.js';
import { resolveTtsConfig } from '@crossfadio/core/server/tts/config.js';
import { estimateTtsDurationSec } from '@crossfadio/core/server/tts/duration.js';
import {
  buildFallbackTemplateText,
  ensureFallbackTtsCached,
  synthesizeTtsWithFallback
} from '@crossfadio/core/server/tts/fallback.js';
import type { CrossfadioPluginConfig } from '../config.js';
import { createDshLlmAdapter } from '../llm-adapter.js';

const SEGUE_LLM_TIMEOUT_MS = 60_000;
const SEGUE_TTS_TIMEOUT_MS = 30_000;
const SEGUE_TTS_WARM_TIMEOUT_MS = 15_000;

export type SegueEmitFn = (payload: Record<string, unknown>, options?: { allowAborted?: boolean }) => void;

export type TriggerSegueInput = {
  userId: string;
  ncmClient: NcmClient;
  from: Track;
  to: Track;
  clientRequestId?: string;
  djPickReasonFallback?: string | null;
};

type ActiveSegueJob = {
  userId: string;
  requestId: string;
  clientRequestId: string | null;
  fromId: string;
  toId: string;
  controller: AbortController;
  settled: Promise<void>;
};

export class CrossfadioSegueService {
  private readonly activeJobsByUser = new Map<string, ActiveSegueJob>();

  constructor(
    private readonly ctx: Context,
    private readonly config: CrossfadioPluginConfig,
    private readonly broadcastToUser: (userId: string, event: Record<string, unknown>) => void,
    private readonly getDjPickReason: (userId: string, trackId: string) => string | null
  ) {}

  triggerSegue(input: TriggerSegueInput): { requestId: string; clientRequestId: string | null; accepted: true } {
    const previous = this.activeJobsByUser.get(input.userId);
    if (previous) {
      previous.controller.abort(makeAbortReason('superseded'));
    }

    const requestId = randomBytes(8).toString('hex');
    const clientRequestId = input.clientRequestId?.trim() || null;
    const controller = new AbortController();
    const job: ActiveSegueJob = {
      userId: input.userId,
      requestId,
      clientRequestId,
      fromId: input.from.id,
      toId: input.to.id,
      controller,
      settled: Promise.resolve()
    };

    const emit: SegueEmitFn = (payload, options = {}) => {
      if (controller.signal.aborted && !options.allowAborted) return;
      this.broadcastToUser(input.userId, { ...payload, requestId, clientRequestId });
    };

    job.settled = this.runJob(job, input.from, input.to, input.ncmClient, emit, input.djPickReasonFallback)
      .finally(() => {
        if (this.activeJobsByUser.get(input.userId) === job) {
          this.activeJobsByUser.delete(input.userId);
        }
      });

    this.activeJobsByUser.set(input.userId, job);
    return { requestId, clientRequestId, accepted: true };
  }

  async streamSegueSse(
    input: TriggerSegueInput & { signal: AbortSignal; emit: (eventType: string, payload: Record<string, unknown>) => void }
  ): Promise<{ requestId: string; clientRequestId: string | null }> {
    const requestId = randomBytes(8).toString('hex');
    const clientRequestId = input.clientRequestId?.trim() || null;
    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort(input.signal.reason ?? makeAbortReason('client-closed'));
    if (input.signal.aborted) {
      onParentAbort();
    } else {
      input.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    const job: ActiveSegueJob = {
      userId: input.userId,
      requestId,
      clientRequestId,
      fromId: input.from.id,
      toId: input.to.id,
      controller,
      settled: Promise.resolve()
    };

    const sendSse: SegueEmitFn = (payload, options = {}) => {
      if (controller.signal.aborted && !options.allowAborted) return;
      const eventPayload = { ...payload, requestId, clientRequestId };
      const eventType = typeof payload.type === 'string' ? payload.type : 'message';
      input.emit(eventType, eventPayload);
    };

    try {
      await this.runJob(job, input.from, input.to, input.ncmClient, sendSse, input.djPickReasonFallback);
      return { requestId, clientRequestId };
    } finally {
      input.signal.removeEventListener('abort', onParentAbort);
    }
  }

  buildAudioUrl(filePath: string): string {
    const prefix = normalizePrefix(this.config.routePrefix);
    const relativePath = path.relative(getTtsCacheDir(), filePath);
    if (!isSafeTtsRelativePath(relativePath)) {
      return `${prefix}/segue/audio/${encodeURIComponent(path.basename(filePath))}`;
    }
    return `${prefix}/segue/audio/${relativePath.split(path.sep).map(encodeURIComponent).join('/')}`;
  }

  resolveAudioFilePath(relativePath: string | undefined): string | null {
    if (!isSafeTtsRelativePath(relativePath)) return null;
    const cacheDir = path.resolve(getTtsCacheDir());
    const resolved = path.resolve(cacheDir, relativePath);
    if (resolved !== cacheDir && !resolved.startsWith(`${cacheDir}${path.sep}`)) {
      return null;
    }
    return resolved;
  }

  dispose(): void {
    for (const job of this.activeJobsByUser.values()) {
      job.controller.abort(makeAbortReason('disposed'));
    }
    this.activeJobsByUser.clear();
  }

  private async runJob(
    job: ActiveSegueJob,
    from: Track,
    to: Track,
    ncmClient: NcmClient,
    emit: SegueEmitFn,
    djPickReasonFallback?: string | null
  ): Promise<void> {
    const logger = getLogger();
    const { requestId, clientRequestId, controller } = job;
    const signal = controller.signal;

    const llmTimeout = setTimeout(() => controller.abort(makeAbortReason('llm-timeout')), SEGUE_LLM_TIMEOUT_MS);
    let ttsTimeout: ReturnType<typeof setTimeout> | null = null;

    try {
      const llmClient = createDshLlmAdapter(this.ctx, this.config, {
        role: 'segue',
        disableThinking: true,
        purpose: 'crossfadio:segue'
      });

      const ttsEnabled = this.config.tts.enabled && hasTtsCredentials(this.config);
      const ttsConfig = ttsEnabled ? resolveTtsConfig(job.userId) : null;

      const releaseForeground = beginForegroundLlmWork();
      let segueResult: Awaited<ReturnType<typeof generateSegue>>;
      try {
        segueResult = await generateSegue({
          userId: job.userId,
          from,
          to,
          ncmClient,
          llmClient,
          signal,
          djPickReasonFallback: djPickReasonFallback ?? this.getDjPickReason(job.userId, to.id),
          emitDelta: (say) => emit({ type: 'segue.delta', say }),
          maxSayUnits: ttsConfig?.provider === 'tencent-cloud' ? TENCENT_TTS_MAX_INPUT_UNITS : undefined
        });
      } finally {
        releaseForeground();
      }

      clearTimeout(llmTimeout);
      if (signal.aborted) return;

      if (!segueResult) {
        emit({ type: 'segue.degraded', reason: 'parse-failed' });
        return;
      }

      const segueOutput = segueResult.segue;
      const textDerivedDurationSec = estimateTtsDurationSec(segueOutput.say);

      if (!ttsConfig) {
        emit({
          type: 'segue.tts-ready',
          audioUrl: null,
          speechDurationSec: textDerivedDurationSec,
          segue: segueOutput
        });
        return;
      }

      ttsTimeout = setTimeout(() => controller.abort(makeAbortReason('tts-timeout')), SEGUE_TTS_TIMEOUT_MS);
      const speechDurationSec = estimateTtsDurationSec(segueOutput.say, ttsConfig.speed);
      const ttsClient = new TtsClient(ttsConfig);
      const fallbackText = buildFallbackTemplateText(to);

      try {
        const ttsResult = await synthesizeTtsWithFallback(
          ttsConfig,
          segueOutput.say,
          fallbackText,
          (text) => ttsClient.synthesize(text, { signal })
        );

        if (ttsTimeout) {
          clearTimeout(ttsTimeout);
          ttsTimeout = null;
        }
        if (signal.aborted) return;

        const effectiveSegue = ttsResult.fallback
          ? { ...segueOutput, say: fallbackText }
          : segueOutput;
        const effectiveSpeechDurationSec = ttsResult.fallback
          ? estimateTtsDurationSec(fallbackText, ttsConfig.speed)
          : speechDurationSec;

        emit({
          type: 'segue.tts-ready',
          audioUrl: this.buildAudioUrl(ttsResult.filePath),
          speechDurationSec: effectiveSpeechDurationSec,
          fallbackTts: ttsResult.fallback,
          segue: effectiveSegue
        });

        if (!ttsResult.fallback) {
          await warmFallbackTtsWithinPermit(ttsConfig, fallbackText, ttsClient, signal);
        }
      } catch (ttsErr) {
        if (ttsTimeout) {
          clearTimeout(ttsTimeout);
          ttsTimeout = null;
        }
        if (signal.aborted) {
          const reason = abortReason(controller.signal.reason) ?? 'aborted';
          if (reason === 'tts-timeout') {
            emit({
              type: 'segue.tts-ready',
              audioUrl: null,
              speechDurationSec: textDerivedDurationSec,
              segue: segueOutput
            }, { allowAborted: true });
          }
          return;
        }
        logger.warn({ err: ttsErr, requestId, clientRequestId }, 'TTS synthesis failed in DSH segue; degrading to text-only');
        emit({
          type: 'segue.tts-ready',
          audioUrl: null,
          speechDurationSec: textDerivedDurationSec,
          segue: segueOutput
        });
      }
    } catch (err) {
      if (signal.aborted) {
        const reason = abortReason(controller.signal.reason) ?? 'aborted';
        logger.info({ requestId, clientRequestId, reason }, 'DSH Segue job aborted');
        if (reason === 'llm-timeout' || reason === 'tts-timeout') {
          emit({ type: 'segue.degraded', reason }, { allowAborted: true });
        }
        return;
      }
      logger.warn({ err, requestId, clientRequestId }, 'DSH Segue job failed');
      emit({ type: 'segue.degraded', reason: 'error' });
    } finally {
      clearTimeout(llmTimeout);
      if (ttsTimeout) clearTimeout(ttsTimeout);
    }
  }
}

function hasTtsCredentials(config: CrossfadioPluginConfig): boolean {
  if (config.tts.provider === 'tencent-cloud') {
    return Boolean(config.tts.secretId?.trim() && config.tts.secretKey?.trim());
  }
  return Boolean(config.tts.apiKey?.trim());
}

async function warmFallbackTtsWithinPermit(
  ttsConfig: TtsConfig,
  fallbackText: string,
  ttsClient: TtsClient,
  signal: AbortSignal
): Promise<void> {
  const warmController = new AbortController();
  const warmTimer = setTimeout(() => warmController.abort(new Error('warm-timeout')), SEGUE_TTS_WARM_TIMEOUT_MS);
  const abortFromParent = (): void => warmController.abort(signal.reason ?? new Error('aborted'));
  if (signal.aborted) abortFromParent();
  else signal.addEventListener('abort', abortFromParent, { once: true });

  try {
    await ensureFallbackTtsCached(ttsConfig, fallbackText, (text) =>
      ttsClient.synthesize(text, { signal: warmController.signal })
    );
  } catch (err) {
    getLogger().warn({ err }, 'Failed to warm fallback TTS template');
  } finally {
    clearTimeout(warmTimer);
    signal.removeEventListener('abort', abortFromParent);
  }
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim() || '/api/crossfadio';
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

function isSafeTtsRelativePath(value: string | undefined): value is string {
  if (!value) return false;
  return !path.isAbsolute(value) && !value.includes('..') && !value.includes('\\');
}

function makeAbortReason(reason: string): Error {
  const err = new Error(`segue:${reason}`);
  err.name = 'SegueAbortReason';
  return err;
}

function abortReason(value: unknown): string | null {
  if (value instanceof Error && value.name === 'SegueAbortReason') {
    return value.message.replace(/^segue:/, '');
  }
  return null;
}
