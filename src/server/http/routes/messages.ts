import type { Request, Response } from 'express';
import type { NcmClient } from '@crossfadio/core/server/ncm/client.js';
import { getRecentMessages } from '@crossfadio/core/server/store/messages.js';

type AuthedRequest = Request & { userId: string; ncmClient: NcmClient };

export function createGetRecentMessagesHandler() {
  return (req: Request, res: Response): void => {
    const { userId } = req as AuthedRequest;
    const messages = getRecentMessages(userId, 20);
    res.json({ ok: true, messages });
  };
}
