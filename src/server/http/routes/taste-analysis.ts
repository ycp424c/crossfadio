import type { Request, Response } from 'express';
import { resolveLlmConfig } from '../../llm/config.js';
import { LlmClient } from '@crossfadio/core/server/llm/client.js';
import type { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { getLogger } from '@crossfadio/core/server/logger.js';
import { getPref, setPref } from '@crossfadio/core/server/store/prefs.js';
import {
  isTasteAnalysisAbortError,
  runTasteAnalysisCore
} from '@crossfadio/core/server/taste-analysis.js';
import {
  acquireResourcePermit,
  ResourceLimitError,
  type ResourcePermit
} from '../../resource-governor.js';
import { sendResourceLimitResponse } from '../resource-limit-response.js';

type AuthedRequest = Request & { userId: string; ncmClient: NcmClient };

export async function runTasteAnalysis(userId: string, ncmClient: NcmClient): Promise<string | null> {
  const logger = getLogger();

  let permit: ResourcePermit | null = null;
  try {
    permit = acquireResourcePermit(userId, 'taste_analysis');
  } catch (err) {
    if (err instanceof ResourceLimitError) {
      logger.warn({ code: err.code, userId }, 'Taste analysis skipped by resource governor');
      throw err;
    }
    throw err;
  }

  try {
    const llmConfig = resolveLlmConfig(userId);
    const llmClient = llmConfig ? new LlmClient(llmConfig) : null;
    return await runTasteAnalysisCore({ userId, ncmClient, llmClient });
  } finally {
    permit.release();
  }
}

export function createAnalyzeTasteHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const { userId, ncmClient } = req as AuthedRequest;

    try {
      const taste = await runTasteAnalysis(userId, ncmClient);

      if (taste === null) {
        res.status(502).json({ ok: false, message: '品味分析失败，请稍后重试' });
        return;
      }

      if (taste === '') {
        res.json({ ok: true, taste: '', message: '红心歌单为空，无法分析' });
        return;
      }

      res.json({ ok: true, taste });
    } catch (err) {
      if (err instanceof ResourceLimitError) {
        sendResourceLimitResponse(res, err);
        return;
      }
      if (isTasteAnalysisAbortError(err)) {
        getLogger().warn({ err, userId }, 'Taste analysis timed out');
        res.status(504).json({ ok: false, message: '品味分析超时，请稍后重试' });
      } else {
        throw err;
      }
    }
  };
}

const inFlightTaste = new Set<string>();
const TASTE_REFRESH_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export function scheduleTasteAnalysisIfDue(userId: string, ncmClient: NcmClient): void {
  if (inFlightTaste.has(userId)) return;

  const lastRunStr = getPref<string>(userId, 'tasteAnalysis.lastRun');
  if (lastRunStr) {
    const lastRun = new Date(lastRunStr).getTime();
    if (Number.isFinite(lastRun) && (Date.now() - lastRun) < TASTE_REFRESH_INTERVAL_MS) {
      return;
    }
  }

  inFlightTaste.add(userId);
  getLogger().info({ userId, lastRun: lastRunStr ?? 'never' }, 'Scheduling background taste analysis');

  runTasteAnalysis(userId, ncmClient)
    .then((taste) => {
      if (taste !== null) {
        setPref(userId, 'tasteAnalysis.lastRun', new Date().toISOString());
      }
    })
    .catch((err) => {
      if (err instanceof ResourceLimitError) {
        getLogger().warn({ code: err.code, userId }, 'Background taste analysis skipped by resource governor');
        return;
      }
      getLogger().error({ err, userId }, 'Background taste analysis crashed');
    })
    .finally(() => {
      inFlightTaste.delete(userId);
    });
}
