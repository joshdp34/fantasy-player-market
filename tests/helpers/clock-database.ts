import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/**
 * A D1-shaped database over node:sqlite whose SQL clock follows the test
 * clock. Long replays use it to move through a past season: Miniflare's D1
 * always reads the real time in unixepoch(). It covers the D1 calls this
 * project makes, applies every migration, and enforces foreign keys as D1 does.
 * It is for tests only; the hosted limits on statement and value size are not
 * checked here.
 */
export async function clockDatabase(now: () => number) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.function(
    'unixepoch',
    { varargs: true, deterministic: false },
    (...args: SQLInputValue[]) => {
      const modifiers = args.filter(
        (a) => typeof a === 'string' && /^(subsec|now)$/i.test(a),
      );
      const value =
        args.length === 0 || /^(subsec|now)$/i.test(String(args[0]))
          ? now()
          : typeof args[0] === 'number'
            ? args[0] * 1000
            : Date.parse(String(args[0]));
      if (Number.isNaN(value)) return null;
      const seconds = value / 1000;
      return modifiers.some((m) => String(m).toLowerCase() === 'subsec')
        ? seconds
        : Math.floor(seconds);
    },
  );
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of (await readdir('migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    sqlite.exec('BEGIN');
    try {
      sqlite.exec(await readFile(join('migrations', file), 'utf8'));
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw new Error(`${file}: ${(error as Error).message}`, { cause: error });
    }
  }

  const values = (args: unknown[]) =>
    args.map((a) => {
      if (a === undefined) throw new Error('D1_TYPE_ERROR: undefined binding');
      return typeof a === 'boolean' ? Number(a) : (a as SQLInputValue);
    });
  const execute = (sql: string, args: unknown[]) => {
    try {
      const statement = sqlite.prepare(sql);
      if (statement.columns().length) {
        const rows = statement.all(...values(args)) as Record<
          string,
          unknown
        >[];
        return { rows, changes: rows.length, lastRowId: 0 };
      }
      const result = statement.run(...values(args));
      return {
        rows: [] as Record<string, unknown>[],
        changes: Number(result.changes),
        lastRowId: Number(result.lastInsertRowid),
      };
    } catch (error) {
      throw new Error(`D1_ERROR: ${(error as Error).message}`, {
        cause: error,
      });
    }
  };
  const response = (r: ReturnType<typeof execute>) => ({
    success: true,
    results: r.rows,
    meta: { changes: r.changes, last_row_id: r.lastRowId, duration: 0 },
  });

  class Statement {
    constructor(
      readonly sql: string,
      readonly args: unknown[] = [],
    ) {}
    bind(...args: unknown[]) {
      return new Statement(this.sql, args);
    }
    async first(column?: string) {
      const row = execute(this.sql, this.args).rows[0] ?? null;
      return column && row ? (row[column] ?? null) : row;
    }
    async all() {
      return response(execute(this.sql, this.args));
    }
    async run() {
      return response(execute(this.sql, this.args));
    }
    async raw() {
      return execute(this.sql, this.args).rows.map((r) => Object.values(r));
    }
  }

  const db = {
    prepare: (sql: string) => new Statement(sql),
    async batch(statements: Statement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((s) => response(execute(s.sql, s.args)));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
  } as unknown as D1Database;
  return { db, close: () => sqlite.close() };
}
