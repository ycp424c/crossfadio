import React from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-tool/client';
import { setApiRoutePrefix } from './api';
import { CrossfadioRecommendCard, CrossfadioStatusToolCard } from './slots/CrossfadioToolCards';
import { MiniPlayerOverlay } from './slots/MiniPlayerOverlay';
import { RadioPanel } from './slots/RadioPanel';
import { RadioSidebarIcon } from './slots/RadioSidebarIcon';

export const name = 'crossfadio-client';
export const inject = ['slots', 'layout'] as const;

export interface SyncedConfigRef<T> {
  get(): T;
}

export interface CrossfadioClientConfig {
  routePrefix?: string | SyncedConfigRef<string | undefined>;
}

function resolveClientRoutePrefix(config: CrossfadioClientConfig | undefined): string | undefined {
  const raw = config?.routePrefix;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof raw.get === 'function') {
    const value = raw.get();
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

export function apply(ctx: Context, config: CrossfadioClientConfig = {}): void {
  const routePrefix = resolveClientRoutePrefix(config);
  if (routePrefix) {
    setApiRoutePrefix(routePrefix);
  }

  const selectPanel = (id: string): void => {
    ctx.layout.selectPanel(id as never);
  };

  const BoundMiniPlayerOverlay = () => React.createElement(MiniPlayerOverlay, {
    onOpenPanel: () => selectPanel('crossfadio')
  });

  const BoundRadioPanel = () => React.createElement(RadioPanel, {
    onBackToChat: () => selectPanel('conversation')
  });

  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: 'crossfadio-mini-player', order: 50 },
      BoundMiniPlayerOverlay
    )
  );

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: 'crossfadio', order: 25, label: 'AI DJ 电台' },
      RadioSidebarIcon
    )
  );

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      { name: 'main', key: 'crossfadio' as never },
      BoundRadioPanel
    )
  );

  ctx.slots.inject('tool.call.toolview', function* () {
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'crossfadio_recommend' }, CrossfadioRecommendCard);
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'crossfadio_now_playing' }, CrossfadioStatusToolCard);
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'crossfadio_control' }, CrossfadioStatusToolCard);
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'crossfadio_set_directive' }, CrossfadioStatusToolCard);
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'crossfadio_analyze_taste' }, CrossfadioStatusToolCard);
  });
}

export { useCrossfadioRadioStore } from './store/radio-store';
export { crossfadioApi } from './api';
