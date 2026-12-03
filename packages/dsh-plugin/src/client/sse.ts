import { getApiRoutePrefix } from './api';

export type CrossfadioSseHandler = (eventType: string, payload: Record<string, unknown>) => void;

const SSE_EVENT_TYPES = [
  'hello',
  'radio.state',
  'radio.command',
  'dj.pick-next.progress',
  'dj.pick-next.appended',
  'dj.pick-next.done',
  'segue.delta',
  'segue.tts-ready',
  'segue.degraded',
  'ncm.session'
] as const;

export function connectCrossfadioSse(onEvent: CrossfadioSseHandler): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  let closed = false;
  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const attach = (): void => {
    if (closed) return;
    const url = `${getApiRoutePrefix()}/events`;
    source = new EventSource(url);

    for (const eventType of SSE_EVENT_TYPES) {
      source.addEventListener(eventType, (evt) => {
        if (closed) return;
        try {
          const raw = (evt as MessageEvent<string>).data;
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          onEvent(eventType, parsed);
        } catch {
          // ignore malformed SSE JSON
        }
      });
    }

    source.onerror = () => {
      if (closed) return;
      source?.close();
      source = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(attach, 3_000);
    };
  };

  attach();

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    source?.close();
    source = null;
  };
}
