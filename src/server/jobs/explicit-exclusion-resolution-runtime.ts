import { getConfig } from '@crossfadio/core/server/config.js';
import { decrypt, deriveKey } from '@crossfadio/core/server/crypto.js';
import { broadcastToUser } from '../http/broadcast.js';
import { getLogger } from '@crossfadio/core/server/logger.js';
import { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { resolveTrackIdentity } from '@crossfadio/core/server/ncm/resolver.js';
import { getUserById } from '@crossfadio/core/server/store/users.js';
import type { ExplicitExclusionResolutionRecord } from '@crossfadio/core/server/store/explicit-exclusion-resolutions.js';
import {
  createExplicitExclusionResolutionWorker,
  type ExplicitExclusionResolutionWorker
} from '@crossfadio/core/server/jobs/explicit-exclusion-resolution-worker.js';
import { safeOperationalError } from '@crossfadio/core/server/errors/safe-operational-error.js';

type WorkerOptions = Parameters<typeof createExplicitExclusionResolutionWorker>[0];
type WorkerLogger = {
  warn(payload: Record<string, unknown>, message: string): void;
};

export type ExplicitExclusionResolutionRuntime = {
  start(): void;
  stop(): Promise<void>;
};

export function createExplicitExclusionResolutionRuntime(input: {
  ncmBaseUrl: string;
  createWorker?: (options: WorkerOptions) => ExplicitExclusionResolutionWorker;
  logger?: WorkerLogger;
}): ExplicitExclusionResolutionRuntime {
  const worker = (input.createWorker ?? createExplicitExclusionResolutionWorker)({
    async resolve(record, signal) {
      const user = getUserById(record.userId);
      if (!user) return { status: 'unavailable' };
      const cookie = decrypt(user.ncm_cookie, deriveKey(getConfig().jwtSecret));
      const client = new NcmClient(input.ncmBaseUrl, { getCookie: () => cookie });
      return resolveTrackIdentity({
        title: record.queryTitle,
        artist: record.queryArtist
      }, client, signal);
    },
    onStatus: publishResolutionStatus,
    onError(error) {
      (input.logger ?? getLogger()).warn({
        error: safeOperationalError(error, 'explicit_exclusion_resolution_worker_failed')
      }, 'Explicit Exclusion resolution worker failed');
    }
  });

  return {
    start() {
      worker.start();
    },
    stop() {
      return worker.stop();
    }
  };
}

function publishResolutionStatus(record: ExplicitExclusionResolutionRecord): void {
  if (record.status === 'succeeded') {
    broadcastToUser(record.userId, {
      type: 'chat.intent.notice',
      kind: 'track_exclusion_resolution_succeeded',
      exclusionId: record.resolvedExclusionId,
      message: `已确认《${record.queryTitle}》的唯一版本，硬禁播现已生效。`
    });
    return;
  }
  if (record.status === 'dead') {
    broadcastToUser(record.userId, {
      type: 'chat.intent.notice',
      kind: 'track_exclusion_resolution_dead',
      exclusionId: record.exclusionId,
      message: `在确认期限内仍无法唯一识别《${record.queryTitle}》，本次没有启用硬禁播；请补充艺人后重试。`
    });
  }
}
