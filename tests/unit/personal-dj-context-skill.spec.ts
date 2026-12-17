import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const execFileAsync = promisify(execFile);
const skillDir = path.join(root, 'skills/crossfadio-personal-dj-context');
const skillDocPath = path.join(skillDir, 'SKILL.md');
const buildScript = path.join(
  skillDir,
  'scripts/build_personal_dj_context.py'
);
const uploadScript = path.join(
  skillDir,
  'scripts/upload_personal_dj_context.py'
);

describe('crossfadio Personal DJ Context skill scripts', () => {
  it('builds strict payload from a LifeMesh bundle fixture without raw slice content', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-personal-dj-context-skill-'));
    const bundlePath = path.join(tmpDir, 'bundle.json');
    const outPath = path.join(tmpDir, 'payload.json');

    fs.writeFileSync(bundlePath, JSON.stringify({
      schema_version: '1',
      bundle_id: 'bundle-fixture-1',
      task: {
        description: '为今天的 coding session 生成 AI DJ 上下文'
      },
      slices: [
        {
          slice_id: 'slice-1',
          evidence_role: 'context',
          citation: { label: 'manual-input-v1:focus' },
          heading: 'Focus',
          content: 'SECRET_RAW_CONTENT_SHOULD_NOT_LEAK 代码 专注 debug'
        },
        {
          slice_id: 'slice-2',
          evidence_role: 'raw',
          citation: { label: 'obsidian:daily-note' },
          content: 'another raw private sentence'
        }
      ]
    }));

    execFileSync('python3', [
      buildScript,
      '--bundle-file',
      bundlePath,
      '--out',
      outPath
    ], {
      cwd: root,
      encoding: 'utf-8'
    });

    const payload = JSON.parse(fs.readFileSync(outPath, 'utf-8')) as Record<string, unknown>;
    const serialized = JSON.stringify(payload);

    expect(payload.schemaVersion).toBe(1);
    expect(payload.source).toMatchObject({
      kind: 'lifemesh_bundle',
      bundleId: 'bundle-fixture-1',
      sliceRefs: [
        {
          sliceId: 'slice-1',
          evidenceRole: 'context',
          citationLabel: 'manual-input-v1:focus'
        },
        {
          sliceId: 'slice-2',
          evidenceRole: 'raw',
          citationLabel: 'obsidian:daily-note'
        }
      ]
    });
    expect(serialized).not.toContain('SECRET_RAW_CONTENT_SHOULD_NOT_LEAK');
    expect(serialized).not.toContain('another raw private sentence');
    expect(serialized).not.toContain('"slices"');
    expect(serialized).not.toContain('"content"');
    expect(payload).toHaveProperty('summary');
    expect(payload).toHaveProperty('segueGuidance');
  }, 20_000);

  it('fails with a non-zero status when upload is rejected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-personal-dj-context-upload-'));
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify({ schemaVersion: 1 }));
    const server = createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'boom' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address() as AddressInfo;
      const result = await runScript('python3', [
        uploadScript,
        '--file',
        payloadPath,
        '--base-url',
        `http://127.0.0.1:${address.port}`,
        '--token',
        'cfdj_ctx_test',
        '--timeout',
        '2'
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('upload failed: status=500');
      expect(result.stdout).not.toContain('uploaded Personal DJ Context');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }, 20_000);

  it('defines YAML frontmatter and avoids repo-root hardcoded paths in SKILL.md', () => {
    const content = fs.readFileSync(skillDocPath, 'utf-8');
    const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---\n/);

    expect(frontmatterMatch).not.toBeNull();
    const frontmatter = frontmatterMatch?.[1] ?? '';
    expect(frontmatter).toMatch(/^name:\s*crossfadio-personal-dj-context\s*$/m);
    expect(frontmatter).toMatch(/^description:\s*\S+/m);
    expect(content).not.toContain('From the Crossfadio repo root:');
    expect(content).not.toContain('skills/crossfadio-personal-dj-context/scripts/');
  });

  it('prioritizes explicit task intent over incidental slice keywords', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-personal-dj-context-intent-'));
    const bundlePath = path.join(tmpDir, 'bundle.json');
    const outPath = path.join(tmpDir, 'payload.json');

    fs.writeFileSync(bundlePath, JSON.stringify({
      schema_version: '1',
      bundle_id: 'bundle-intent-1',
      task: {
        description: '为今晚的 coding session 生成 AI DJ 上下文'
      },
      slices: [
        {
          slice_id: 'slice-1',
          evidence_role: 'context',
          citation: { label: 'obsidian:note' },
          heading: 'Weekend',
          content: '昨天去公园跑步了半小时'
        }
      ]
    }));

    execFileSync('python3', [
      buildScript,
      '--bundle-file',
      bundlePath,
      '--out',
      outPath
    ], {
      cwd: root,
      encoding: 'utf-8'
    });

    const payload = JSON.parse(fs.readFileSync(outPath, 'utf-8')) as {
      currentState?: { activity?: string };
    };
    expect(payload.currentState?.activity).toBe('coding');
  }, 20_000);

  it('exits cleanly without traceback when lifemesh binary is missing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-personal-dj-context-missing-bin-'));
    const outPath = path.join(tmpDir, 'payload.json');

    const result = await runScript('python3', [
      buildScript,
      '--lifemesh-bin',
      path.join(tmpDir, 'does-not-exist-lifemesh'),
      '--out',
      outPath
    ]);

    expect(result.status).toBe(127);
    expect(result.stderr).toContain('lifemesh binary not found');
    expect(result.stderr).not.toContain('Traceback');
  }, 20_000);

  it('exits cleanly without traceback when upload payload file is missing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfadio-personal-dj-context-missing-file-'));

    const result = await runScript('python3', [
      uploadScript,
      '--file',
      path.join(tmpDir, 'missing-payload.json'),
      '--token',
      'cfdj_ctx_test'
    ]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('failed to read payload file');
    expect(result.stderr).not.toContain('Traceback');
  }, 20_000);
});

async function runScript(command: string, args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(command, args, {
      cwd: root,
      encoding: 'utf-8'
    });
    return {
      status: 0,
      stdout: result.stdout,
      stderr: result.stderr
    };
  } catch (err) {
    const failed = err as { code?: number | null; stdout?: string; stderr?: string };
    return {
      status: typeof failed.code === 'number' ? failed.code : null,
      stdout: failed.stdout ?? '',
      stderr: failed.stderr ?? ''
    };
  }
}
