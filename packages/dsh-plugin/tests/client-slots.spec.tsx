// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import * as clientEntry from '../src/client/index';

describe('dsh-plugin-crossfadio client slots & bundle contract', () => {
  it('registers shell.overlay, sidebar.panellist, main, and 5 tool.call.toolview slots and cleanly disposes', () => {
    const injectedSlots: string[] = [];
    const registeredEntries: Array<{ slot: string; keyOrId: string }> = [];
    let disposeCount = 0;

    const mockCtx = {
      layout: {
        selectPanel: vi.fn()
      },
      slots: {
        inject(slotName: string, factory: () => unknown) {
          injectedSlots.push(slotName);
          const result = factory();
          // Support both single disposer and generator factories (ui-tool pattern)
          if (result && typeof (result as Iterable<unknown>)[Symbol.iterator] === 'function') {
            for (const _ of result as Iterable<unknown>) {
              // exhaust generator
            }
          }
          return () => {};
        },
        register(options: { name: string; id?: string; key?: string }) {
          registeredEntries.push({
            slot: options.name,
            keyOrId: options.id ?? options.key ?? ''
          });
          return () => {
            disposeCount += 1;
          };
        }
      }
    } as unknown as Context;

    clientEntry.apply(mockCtx, { routePrefix: '/api/crossfadio' });

    expect(injectedSlots).toEqual(['shell.overlay', 'sidebar.panellist', 'main', 'tool.call.toolview']);
    expect(registeredEntries).toEqual([
      { slot: 'shell.overlay', keyOrId: 'crossfadio-mini-player' },
      { slot: 'sidebar.panellist', keyOrId: 'crossfadio' },
      { slot: 'main', keyOrId: 'crossfadio' },
      { slot: 'tool.call.toolview', keyOrId: 'crossfadio_recommend' },
      { slot: 'tool.call.toolview', keyOrId: 'crossfadio_now_playing' },
      { slot: 'tool.call.toolview', keyOrId: 'crossfadio_control' },
      { slot: 'tool.call.toolview', keyOrId: 'crossfadio_set_directive' },
      { slot: 'tool.call.toolview', keyOrId: 'crossfadio_analyze_taste' }
    ]);
    expect(disposeCount).toBe(0);
  });

  it('built dist/client/index.js invokes window.__ModuleLoader__.load with only react externalized', () => {
    const bundlePath = path.resolve(__dirname, '../dist/client/index.js');
    expect(fs.existsSync(bundlePath)).toBe(true);
    const code = fs.readFileSync(bundlePath, 'utf8');

    expect(code).toContain("window.__ModuleLoader__.load({");
    expect(code).toContain("id: 'dsh-plugin-crossfadio'");

    const requires = [...code.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((m) => m[2]);
    expect(requires.length).toBeGreaterThan(0);
    expect([...new Set(requires)]).toEqual(['react']);
    expect(code).not.toContain('dsh-client-ui-primitives');
  });
});
