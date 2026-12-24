/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { describe, expect, it } from 'vitest';
import { rollbackMigrations, runMigrations } from '@process/services/database/migrations';
import {
  CURRENT_DB_VERSION,
  getDatabaseVersion,
  initSchema,
  setDatabaseVersion,
} from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const BOT_TABLES = ['bot_messages', 'bot_tasks', 'bots'];

function listBotTables(driver: TestSqliteDriver): string[] {
  const rows = driver
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN ('bots', 'bot_messages', 'bot_tasks')
       ORDER BY name ASC`
    )
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

function listBotIndexes(driver: TestSqliteDriver): string[] {
  const rows = driver
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'index' AND name IN (
         'idx_bots_pinned_updated',
         'idx_bots_last_message',
         'idx_bot_messages_bot_created',
         'idx_bot_tasks_bot_created'
       )
       ORDER BY name ASC`
    )
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

function getColumnNames(driver: TestSqliteDriver, table: string): string[] {
  const rows = driver.pragma(`table_info(${table})`) as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

describe('bots database migration', () => {
  it('bumps the schema version to include the bots migration', () => {
    expect(CURRENT_DB_VERSION).toBe(30);
  });

  it('creates bots tables and indexes in the baseline schema', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      expect(listBotTables(driver)).toEqual(BOT_TABLES);
      expect(listBotIndexes(driver)).toEqual([
        'idx_bot_messages_bot_created',
        'idx_bot_tasks_bot_created',
        'idx_bots_last_message',
        'idx_bots_pinned_updated',
      ]);
      expect(getColumnNames(driver, 'bots')).toEqual([
        'id',
        'name',
        'emoji',
        'label',
        'goal',
        'model_id',
        'status',
        'pinned',
        'hidden',
        'last_message_at',
        'created_at',
        'updated_at',
        'workspace',
      ]);
      expect(getColumnNames(driver, 'bot_messages')).toEqual([
        'id',
        'bot_id',
        'role',
        'content',
        'task_id',
        'kind',
        'meta',
        'created_at',
      ]);
      expect(getColumnNames(driver, 'bot_tasks')).toEqual(['id', 'bot_id', 'title', 'status', 'created_at']);
    } finally {
      driver.close();
    }
  });

  it('upgrades a v26 database to the bots schema', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      driver.exec('DROP TABLE bot_messages');
      driver.exec('DROP TABLE bot_tasks');
      driver.exec('DROP TABLE bots');
      setDatabaseVersion(driver, 26);

      runMigrations(driver, 26, CURRENT_DB_VERSION);
      setDatabaseVersion(driver, CURRENT_DB_VERSION);

      expect(getDatabaseVersion(driver)).toBe(30);
      expect(listBotTables(driver)).toEqual(BOT_TABLES);
      expect(listBotIndexes(driver)).toHaveLength(4);
      expect(getColumnNames(driver, 'bots')).toContain('workspace');
      expect(getColumnNames(driver, 'bot_messages')).toContain('kind');
      expect(getColumnNames(driver, 'bot_messages')).toContain('meta');
    } finally {
      driver.close();
    }
  });

  it('migrates v28 bot_messages rows with a text kind default and nullable meta', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      driver.exec('DROP TABLE bot_messages');
      driver.exec(`CREATE TABLE bot_messages (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        task_id TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
      )`);
      driver
        .prepare(
          `INSERT INTO bots (id, name, emoji, goal, status, pinned, hidden, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('bot-1', 'Legacy', '🤖', 'Goal', 'idle', 0, 0, 100, 100);
      driver
        .prepare('INSERT INTO bot_messages (id, bot_id, role, content, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('legacy-message', 'bot-1', 'user', 'Legacy text', null, 100);
      setDatabaseVersion(driver, 28);

      runMigrations(driver, 28, 29);
      setDatabaseVersion(driver, 29);

      expect(getDatabaseVersion(driver)).toBe(29);
      const row = driver.prepare('SELECT kind, meta FROM bot_messages WHERE id = ?').get('legacy-message') as {
        kind: string;
        meta: string | null;
      };
      expect(row).toEqual({ kind: 'text', meta: null });

      // Re-running v29 must be a no-op (idempotent guards).
      expect(() => runMigrations(driver, 28, 29)).not.toThrow();
    } finally {
      driver.close();
    }
  });

  it('migrates v29 bots rows with a nullable workspace column', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      driver.exec('DROP TABLE bot_messages');
      driver.exec('DROP TABLE bot_tasks');
      driver.exec('DROP TABLE bots');
      driver.exec(`CREATE TABLE bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL,
        label TEXT,
        goal TEXT NOT NULL,
        model_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        pinned INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        last_message_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`);
      driver
        .prepare(
          `INSERT INTO bots (id, name, emoji, goal, status, pinned, hidden, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('bot-1', 'Legacy', '🤖', 'Goal', 'idle', 0, 0, 100, 100);
      setDatabaseVersion(driver, 29);

      runMigrations(driver, 29, 30);
      setDatabaseVersion(driver, 30);

      expect(getDatabaseVersion(driver)).toBe(30);
      expect(getColumnNames(driver, 'bots')).toContain('workspace');
      const row = driver.prepare('SELECT workspace FROM bots WHERE id = ?').get('bot-1') as {
        workspace: string | null;
      };
      expect(row).toEqual({ workspace: null });

      // Re-running v30 must be a no-op (idempotent guard).
      expect(() => runMigrations(driver, 29, 30)).not.toThrow();
    } finally {
      driver.close();
    }
  });

  it('rolls back the bots migration cleanly', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      setDatabaseVersion(driver, 27);

      rollbackMigrations(driver, 27, 26);
      setDatabaseVersion(driver, 26);

      expect(getDatabaseVersion(driver)).toBe(26);
      expect(listBotTables(driver)).toEqual([]);
      expect(listBotIndexes(driver)).toEqual([]);
    } finally {
      driver.close();
    }
  });

  it('migrates a fresh database to the current version', () => {
    const driver = new TestSqliteDriver();
    try {
      initSchema(driver);
      runMigrations(driver, 0, CURRENT_DB_VERSION);
      setDatabaseVersion(driver, CURRENT_DB_VERSION);

      expect(getDatabaseVersion(driver)).toBe(CURRENT_DB_VERSION);
      expect(listBotTables(driver)).toEqual(BOT_TABLES);
    } finally {
      driver.close();
    }
  });
});
