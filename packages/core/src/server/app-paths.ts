import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP_NAME = 'Crossfadio';
const APP_DIR_NAME = '.crossfadio';

let appDataDirOverride: string | null = null;
let userTemplateDirOverride: string | null = null;

export function setAppDataDirOverride(dir: string | null): void {
  appDataDirOverride = dir?.trim() || null;
}

export function setUserTemplateDirOverride(dir: string | null): void {
  userTemplateDirOverride = dir?.trim() || null;
}

export function resolveAppDataDir(): string {
  const override = appDataDirOverride || process.env.CROSSFADIO_DATA_DIR?.trim();
  const root = override || defaultAppDataDir();
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function resolveStateDbPath(): string {
  return path.join(resolveAppDataDir(), 'state.db');
}

export function resolveSecretsFilePath(): string {
  return path.join(resolveAppDataDir(), 'secrets.json');
}

export function resolveLogsDir(): string {
  const logsDir = path.join(resolveAppDataDir(), 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  return logsDir;
}

export function resolveUserCorpusDir(): string {
  const userDir = path.join(resolveAppDataDir(), 'user');
  fs.mkdirSync(userDir, { recursive: true });
  return userDir;
}

export function resolveUserDir(ncmId: string): string {
  const userDir = path.join(resolveAppDataDir(), 'users', ncmId);
  fs.mkdirSync(userDir, { recursive: true });
  return userDir;
}

export function resolveUserTemplateDir(): string {
  return userTemplateDirOverride || path.resolve(process.cwd(), 'user-template');
}

function defaultAppDataDir(): string {
  const home = os.homedir();

  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', APP_NAME);
    case 'win32':
      return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
    default:
      return path.join(home, APP_DIR_NAME);
  }
}
