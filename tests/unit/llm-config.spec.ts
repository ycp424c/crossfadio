import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfigForTest } from '@crossfadio/core/server/config.js';
import { resolveLlmConfig } from '../../src/server/llm/config';
import { _resetDbForTest, initDb } from '@crossfadio/core/server/store/db.js';
import { setPref } from '@crossfadio/core/server/store/prefs.js';

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env.CROSSFADIO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-llm-config-'));
  process.env.CROSSFADIO_JWT_SECRET = 'unit-test-secret-key-at-least-32-chars';
  process.env.CROSSFADIO_LLM_BASE_URL = 'https://tokenhub.tencentmaas.com/v1';
  process.env.CROSSFADIO_LLM_API_KEY = 'sk-test';
  process.env.CROSSFADIO_LLM_MODEL = 'hy3';
  process.env.CROSSFADIO_TTS_BASE_URL = 'https://tts.example/v1';
  process.env.CROSSFADIO_TTS_API_KEY = 'sk-test-tts';
  resetConfigForTest();
  initDb();
});

afterEach(() => {
  process.env = { ...originalEnv };
  resetConfigForTest();
  _resetDbForTest();
});

describe('resolveLlmConfig', () => {
  it('keeps thinking disabled by default', () => {
    expect(resolveLlmConfig('user-a').thinking).toEqual({ type: 'disabled' });
    expect(resolveLlmConfig().thinking).toEqual({ type: 'disabled' });
  });

  it('enables thinking only for the priority user who opted in', async () => {
    const { loadAllowlist } = await import('../../src/server/allowlist');
    const allowlistPath = path.join(process.env.CROSSFADIO_DATA_DIR!, 'allowlist.json');
    fs.writeFileSync(allowlistPath, '["user-a"]');
    loadAllowlist();
    setPref('user-a', 'llm.thinkingEnabled', true);

    expect(resolveLlmConfig('user-a').thinking).toEqual({ type: 'enabled' });
    expect(resolveLlmConfig('user-b').thinking).toEqual({ type: 'disabled' });
  });

  it('keeps thinking disabled for standard users even with a stored true preference', async () => {
    // user-a is NOT on the allowlist → standard tier. A stored preference must
    // not leak into the LLM config: standard users cannot enable thinking.
    const { loadAllowlist } = await import('../../src/server/allowlist');
    const allowlistPath = path.join(process.env.CROSSFADIO_DATA_DIR!, 'allowlist.json');
    fs.writeFileSync(allowlistPath, '[]');
    loadAllowlist();
    setPref('user-a', 'llm.thinkingEnabled', true);

    expect(resolveLlmConfig('user-a').thinking).toEqual({ type: 'disabled' });
  });

  it('enables thinking for priority users who opted in, regardless of a standard user preference', async () => {
    const { loadAllowlist } = await import('../../src/server/allowlist');
    const allowlistPath = path.join(process.env.CROSSFADIO_DATA_DIR!, 'allowlist.json');
    fs.writeFileSync(allowlistPath, '["priority-a"]');
    loadAllowlist();
    setPref('priority-a', 'llm.thinkingEnabled', true);
    setPref('user-b', 'llm.thinkingEnabled', true);

    expect(resolveLlmConfig('priority-a').thinking).toEqual({ type: 'enabled' });
    expect(resolveLlmConfig('user-b').thinking).toEqual({ type: 'disabled' });
  });
});
