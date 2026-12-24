/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { ISqliteDriver, IStatement } from '@process/services/database/drivers/ISqliteDriver';

function toSqlParams(args: unknown[]): SQLInputValue[] {
  return args.map((arg) => (arg === undefined ? null : (arg as SQLInputValue)));
}

class NodeSqliteStatement implements IStatement {
  constructor(private readonly statement: StatementSync) {}

  get(...args: unknown[]): unknown {
    return this.statement.get(...toSqlParams(args));
  }

  all(...args: unknown[]): unknown[] {
    return this.statement.all(...toSqlParams(args)) as unknown[];
  }

  run(...args: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
    const result = this.statement.run(...toSqlParams(args));
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }
}

/**
 * In-memory ISqliteDriver backed by Node's built-in `node:sqlite`.
 * Keeps tests runnable without loading the native better-sqlite3 binding.
 */
export class TestSqliteDriver implements ISqliteDriver {
  private readonly db = new DatabaseSync(':memory:');

  prepare(sql: string): IStatement {
    return new NodeSqliteStatement(this.db.prepare(sql));
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  pragma(sql: string, options?: { simple?: boolean }): unknown {
    const trimmed = sql.trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]*\s*=/.test(trimmed)) {
      this.db.exec(`PRAGMA ${trimmed}`);
      return undefined;
    }

    const rows = this.db.prepare(`PRAGMA ${trimmed}`).all() as Array<Record<string, unknown>>;
    if (options?.simple) {
      const first = rows[0];
      if (!first) return undefined;
      const keys = Object.keys(first);
      return keys.length > 0 ? first[keys[0]] : undefined;
    }
    return rows;
  }

  transaction<T>(fn: (...args: unknown[]) => T): (...args: unknown[]) => T {
    return (...args: unknown[]) => {
      this.db.exec('BEGIN');
      try {
        const result = fn(...args);
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    };
  }

  close(): void {
    this.db.close();
  }
}
