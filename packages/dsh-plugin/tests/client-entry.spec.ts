import { afterEach, describe, expect, it, vi } from 'vitest';
import { getApiRoutePrefix, setApiRoutePrefix } from '../src/client/api';
import { apply, type CrossfadioClientConfig } from '../src/client/index';

type RegisteredEntry = {
  options: Record<string, unknown>;
  component: unknown;
};

function createMockCtx() {
  const injected: string[] = [];
  const registered: RegisteredEntry[] = [];

  const slots = {
    inject: vi.fn((slotName: string, factory: () => unknown) => {
      injected.push(slotName);
      const result = factory();
      if (result && typeof result === 'object' && Symbol.iterator in result) {
        for (const _item of result as Iterable<unknown>) {
          // drain generator registrations
        }
      }
      return () => {};
    }),
    register: vi.fn((options: Record<string, unknown>, component: unknown) => {
      registered.push({ options, component });
      return () => {};
    })
  };

  const layout = {
    selectPanel: vi.fn()
  };

  return {
    ctx: { slots, layout } as unknown as Parameters<typeof apply>[0],
    injected,
    registered
  };
}

function createSyncedConfigProxy(values: Record<string, unknown>): CrossfadioClientConfig {
  return new Proxy(
    {},
    {
      set: () => false,
      defineProperty: () => false,
      deleteProperty: () => false,
      get: (_target, property) =>
        typeof property === 'string'
          ? {
              get: () => values[property],
              getSnapshot: () => values[property],
              subscribe: () => () => {}
            }
          : undefined,
      has: (_target, property) => typeof property === 'string' && Object.hasOwn(values, property),
      ownKeys: () => Object.keys(values),
      getOwnPropertyDescriptor: (_target, property) =>
        typeof property === 'string' && Object.hasOwn(values, property)
          ? {
              configurable: true,
              enumerable: true,
              value: {
                get: () => values[property],
                getSnapshot: () => values[property],
                subscribe: () => () => {}
              }
            }
          : undefined
    }
  ) as unknown as CrossfadioClientConfig;
}

afterEach(() => {
  setApiRoutePrefix('/api/crossfadio');
});

describe('dsh-plugin-crossfadio client entry', () => {
  it('handles 0.4.0 SyncedConfigActivation Proxy with undefined routePrefix and registers all slots', () => {
    const { ctx, injected, registered } = createMockCtx();
    const proxyConfig = createSyncedConfigProxy({});

    expect(() => apply(ctx, proxyConfig)).not.toThrow();
    expect(getApiRoutePrefix()).toBe('/api/crossfadio');
    expect(injected).toEqual(['shell.overlay', 'sidebar.panellist', 'main', 'tool.call.toolview']);
    expect(registered).toHaveLength(8);
    expect(registered.map((r) => r.options)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'shell.overlay', id: 'crossfadio-mini-player' }),
        expect.objectContaining({ name: 'sidebar.panellist', id: 'crossfadio', label: 'AI DJ 电台' }),
        expect.objectContaining({ name: 'main', key: 'crossfadio' }),
        expect.objectContaining({ name: 'tool.call.toolview', key: 'crossfadio_recommend' }),
        expect.objectContaining({ name: 'tool.call.toolview', key: 'crossfadio_now_playing' }),
        expect.objectContaining({ name: 'tool.call.toolview', key: 'crossfadio_control' }),
        expect.objectContaining({ name: 'tool.call.toolview', key: 'crossfadio_set_directive' }),
        expect.objectContaining({ name: 'tool.call.toolview', key: 'crossfadio_analyze_taste' })
      ])
    );
  });

  it('unwraps routePrefix from SyncedConfigActivation Proxy when provided', () => {
    const { ctx } = createMockCtx();
    const proxyConfig = createSyncedConfigProxy({ routePrefix: '/custom/crossfadio' });

    apply(ctx, proxyConfig);
    expect(getApiRoutePrefix()).toBe('/custom/crossfadio');
  });

  it('accepts legacy plain string routePrefix config', () => {
    const { ctx } = createMockCtx();

    apply(ctx, { routePrefix: '/legacy/crossfadio' });
    expect(getApiRoutePrefix()).toBe('/legacy/crossfadio');
  });
});
