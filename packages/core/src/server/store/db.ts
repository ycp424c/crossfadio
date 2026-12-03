import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import Database from 'better-sqlite3';
import { resolveStateDbPath } from '../app-paths.js';
import { runDataMigrations, runMigrations } from './migrations.js';

let dbInstance: Database.Database | null = null;
const require = createRequire(import.meta.url);

export function initDb(options: { dbPath?: string } = {}): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  const dbPath = options.dbPath?.trim() || resolveStateDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  dbInstance = openCompatibleDatabase(dbPath);
  dbInstance.pragma('journal_mode = WAL');
  runMigrations(dbInstance);
  runDataMigrations(dbInstance);

  return dbInstance;
}

function openCompatibleDatabase(dbPath: string): Database.Database {
  try {
    return new Database(dbPath);
  } catch (err) {
    if (!isNativeAbiMismatchError(err)) {
      throw err;
    }
    return openNodeSqliteAdapter(dbPath);
  }
}

function isNativeAbiMismatchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return code === 'ERR_DLOPEN_FAILED' || err.message.includes('NODE_MODULE_VERSION');
}

function openNodeSqliteAdapter(dbPath: string): Database.Database {
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (path: string, opts?: { allowBareNamedParameters?: boolean }) => {
      exec(sql: string): void;
      close(): void;
      prepare(sql: string): {
        get(...params: unknown[]): unknown;
        all(...params: unknown[]): unknown[];
        iterate?(...params: unknown[]): IterableIterator<unknown>;
        run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
      };
    };
  };

  const nativeDb = new DatabaseSync(dbPath, { allowBareNamedParameters: true });
  let txDepth = 0;

  const sanitizeParam = (value: unknown): unknown => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array) && !Buffer.isBuffer(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
      }
      return out;
    }
    return value;
  };

  const normalizeParams = (params: unknown[]): unknown[] => params.map(sanitizeParam);

  const normalizeRow = (row: unknown): unknown => {
    if (row && typeof row === 'object') {
      return Object.assign({}, row);
    }
    return row;
  };

  const adapter = {
    get inTransaction(): boolean {
      return txDepth > 0;
    },
    exec(sql: string) {
      nativeDb.exec(sql);
      return adapter;
    },
    pragma(source: string, options?: { simple?: boolean }) {
      const trimmed = source.trim();
      if (trimmed.includes('=')) {
        nativeDb.exec(`PRAGMA ${trimmed}`);
        return [];
      }
      const rows = nativeDb.prepare(`PRAGMA ${trimmed}`).all().map(normalizeRow);
      if (options?.simple) {
        const first = rows[0] as Record<string, unknown> | undefined;
        if (!first) return undefined;
        const firstKey = Object.keys(first)[0];
        return firstKey ? first[firstKey] : undefined;
      }
      return rows;
    },
    prepare(sql: string) {
      const stmt = nativeDb.prepare(sql);
      let pluckFirst = false;
      const projectRow = (row: unknown): unknown => {
        const plain = normalizeRow(row);
        if (!pluckFirst || !plain || typeof plain !== 'object') return plain;
        const firstKey = Object.keys(plain as Record<string, unknown>)[0];
        return firstKey ? (plain as Record<string, unknown>)[firstKey] : undefined;
      };
      const wrappedStmt = {
        pluck(toggle = true) {
          pluckFirst = toggle;
          return wrappedStmt;
        },
        get(...params: unknown[]) {
          return projectRow(stmt.get(...normalizeParams(params)));
        },
        all(...params: unknown[]) {
          return stmt.all(...normalizeParams(params)).map(projectRow);
        },
        *iterate(...params: unknown[]) {
          const normalized = normalizeParams(params);
          if (typeof stmt.iterate === 'function') {
            for (const row of stmt.iterate(...normalized)) {
              yield projectRow(row);
            }
            return;
          }
          for (const row of stmt.all(...normalized)) {
            yield projectRow(row);
          }
        },
        run(...params: unknown[]) {
          const result = stmt.run(...normalizeParams(params));
          return {
            changes: Number(result.changes),
            lastInsertRowid:
              typeof result.lastInsertRowid === 'bigint'
                ? Number(result.lastInsertRowid)
                : result.lastInsertRowid
          };
        }
      };
      return wrappedStmt;
    },
    transaction<F extends (...args: unknown[]) => unknown>(fn: F) {
      const runWithMode = (mode: '' | 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE') =>
        (...args: Parameters<F>): ReturnType<F> => {
          const isOuter = txDepth === 0;
          const savepointName = `sp_${txDepth}`;
          txDepth += 1;
          nativeDb.exec(isOuter ? (mode ? `BEGIN ${mode}` : 'BEGIN') : `SAVEPOINT ${savepointName}`);
          try {
            const result = fn(...args) as ReturnType<F>;
            nativeDb.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepointName}`);
            return result;
          } catch (err) {
            try {
              nativeDb.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepointName}`);
              if (!isOuter) nativeDb.exec(`RELEASE SAVEPOINT ${savepointName}`);
            } catch {
              // ignore rollback error
            }
            throw err;
          } finally {
            txDepth -= 1;
          }
        };

      const wrapper = runWithMode('');
      return Object.assign(wrapper, {
        default: wrapper,
        deferred: runWithMode('DEFERRED'),
        immediate: runWithMode('IMMEDIATE'),
        exclusive: runWithMode('EXCLUSIVE')
      });
    },
    close() {
      nativeDb.close();
      return adapter;
    }
  };

  return adapter as unknown as Database.Database;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    throw new Error('Database is not initialized.');
  }

  return dbInstance;
}

export function closeDb(): void {
  dbInstance?.close();
  dbInstance = null;
}

export function _resetDbForTest(): void {
  closeDb();
}
