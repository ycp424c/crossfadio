import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as plugin from '../src/plugin/index.js';
import { CROSSFADIO_TOOL_NAMES } from '../src/plugin/dsh-tools/dj-tools.js';

describe('dsh-plugin-crossfadio lifecycle', () => {
  let tempDir = '';
  let rootCtx: Context | null = null;

  afterEach(async () => {
    rootCtx = null;
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('registers tools, system prompt section, webServer prefix, and disposes cleanly', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-plugin-life-'));

    const registeredTools: string[] = [];
    const disposedTools: string[] = [];
    const promptSections: string[] = [];
    const disposedPrompts: string[] = [];
    const registeredRoutes: Array<{ kind: string; path: string }> = [];
    const disposedRoutes: string[] = [];

    rootCtx = new Context();
    rootCtx.provide('llm', {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: async () => [{ id: 'deepseek-chat' }],
      async *stream() {}
    } as never);
    rootCtx.provide('tools', {
      register(def: { name: string }) {
        registeredTools.push(def.name);
        return () => {
          disposedTools.push(def.name);
        };
      }
    } as never);
    rootCtx.provide('agents', {
      list: () => [],
      create: vi.fn()
    } as never);
    rootCtx.provide('systemPrompt', {
      section(spec: { name: string }) {
        promptSections.push(spec.name);
        return () => {
          disposedPrompts.push(spec.name);
        };
      }
    } as never);
    rootCtx.provide('webServer', {
      register(entry: { kind: string; path: string }) {
        registeredRoutes.push({ kind: entry.kind, path: entry.path });
        return () => {
          disposedRoutes.push(entry.path);
        };
      }
    } as never);

    const fork = rootCtx.plugin(plugin, {
      dataDir: tempDir,
      routePrefix: '/api/crossfadio',
      ncm: { autoStart: false, port: 3000 }
    });

    await new Promise((r) => setTimeout(r, 30));

    expect(registeredTools).toEqual([...CROSSFADIO_TOOL_NAMES]);
    expect(promptSections).toEqual(['crossfadio-dj-capabilities']);
    expect(registeredRoutes).toEqual([{ kind: 'prefix', path: '/api/crossfadio' }]);
    expect(rootCtx.get('crossfadio')).toBeDefined();
    expect(fs.existsSync(path.join(tempDir, 'crossfadio.sqlite'))).toBe(true);

    await fork.dispose();
    await new Promise((r) => setTimeout(r, 30));

    expect(disposedTools).toEqual([...CROSSFADIO_TOOL_NAMES]);
    expect(disposedPrompts).toEqual(['crossfadio-dj-capabilities']);
    expect(disposedRoutes).toEqual(['/api/crossfadio']);
  });
});
