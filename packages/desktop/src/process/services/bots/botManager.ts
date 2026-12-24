/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import path from 'path';
import { ipcBridge } from '@/common';
import { uuid } from '@/common/utils';
import type { Bot, BotMessage, BotRole, BotStatus, BotTask } from '@/common/types/bot';
import { ensureDirectory } from '@process/utils';
import type { ISqliteDriver } from '@process/services/database/drivers/ISqliteDriver';
import { runMigrations } from '@process/services/database/migrations';
import { resolveLegacyDatabasePath } from '@process/services/database/runLegacyDatabaseMigrations';
import {
  CURRENT_DB_VERSION,
  getDatabaseVersion,
  initSchema,
  setDatabaseVersion,
} from '@process/services/database/schema';

type BotRow = {
  id: string;
  name: string;
  emoji: string;
  label: string | null;
  goal: string;
  model_id: string | null;
  workspace: string | null;
  status: string;
  pinned: number;
  hidden: number;
  last_message_at: number | null;
  created_at: number;
  updated_at: number;
};

type BotMessageRow = {
  id: string;
  bot_id: string;
  role: string;
  content: string;
  task_id: string | null;
  kind: string | null;
  meta: string | null;
  created_at: number;
};

export type BotMessageKind = 'text' | 'secure_form' | 'action_card';

export type BotMessageMeta = Record<string, unknown>;

export type BotMessageRecord = BotMessage & {
  kind: BotMessageKind;
  meta?: BotMessageMeta;
};

type BotTaskRow = {
  id: string;
  bot_id: string;
  title: string;
  status: string;
  created_at: number;
};

const BOT_STATUSES: ReadonlySet<BotStatus> = new Set(['idle', 'thinking', 'working', 'waiting', 'blocked', 'done']);
const BOT_TASK_STATUSES: ReadonlySet<BotTask['status']> = new Set(['queued', 'running', 'done', 'failed']);

function rowToBot(row: BotRow): Bot {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    ...(row.label !== null ? { label: row.label } : {}),
    goal: row.goal,
    ...(row.model_id !== null ? { model_id: row.model_id } : {}),
    ...(row.workspace ? { workspace: row.workspace } : {}),
    status: row.status as BotStatus,
    pinned: row.pinned !== 0,
    hidden: row.hidden !== 0,
    ...(row.last_message_at !== null ? { last_message_at: row.last_message_at } : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const parseMessageMeta = (raw: string | null): BotMessageMeta | undefined => {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as BotMessageMeta;
    }
  } catch {
    // Ignore malformed metadata and surface the message without it.
  }
  return undefined;
};

function rowToMessage(row: BotMessageRow): BotMessageRecord {
  const meta = parseMessageMeta(row.meta);
  const kind: BotMessageKind =
    row.kind === 'secure_form' ? 'secure_form' : row.kind === 'action_card' ? 'action_card' : 'text';
  return {
    id: row.id,
    bot_id: row.bot_id,
    role: row.role as BotRole,
    content: row.content,
    ...(row.task_id !== null ? { task_id: row.task_id } : {}),
    kind,
    ...(meta ? { meta } : {}),
    created_at: row.created_at,
  };
}

function rowToTask(row: BotTaskRow): BotTask {
  return {
    id: row.id,
    bot_id: row.bot_id,
    title: row.title,
    status: row.status as BotTask['status'],
    created_at: row.created_at,
  };
}

function buildTaskTitle(content: string): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const title = (firstLine ?? 'New task').slice(0, 80);
  return title || 'New task';
}

export type CreateBotParams = {
  name: string;
  emoji: string;
  label?: string;
  goal: string;
  model_id?: string;
  workspace?: string;
};

const normalizeWorkspace = (value?: string | null): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export type UpdateBotParams = { id: string } & Partial<Bot>;

export type AppendBotMessageParams = {
  botId: string;
  role: BotRole;
  content: string;
  taskId?: string;
  kind?: BotMessageKind;
  meta?: BotMessageMeta;
};

export type UpdateBotMessageParams = {
  id: string;
  kind?: BotMessageKind;
  meta?: BotMessageMeta;
};

export type CreateBotTaskParams = {
  botId: string;
  id?: string;
  title: string;
  status?: BotTask['status'];
};

export type BotManager = {
  list: () => Bot[];
  create: (params: CreateBotParams) => Bot;
  update: (params: UpdateBotParams) => Bot;
  delete: (params: { id: string }) => void;
  getMessages: (params: { botId: string; limit?: number }) => BotMessageRecord[];
  getMessage: (params: { id: string }) => BotMessageRecord | null;
  sendMessage: (params: { botId: string; content: string }) => { ackMessageId: string; taskId: string };
  getTasks: (params: { botId: string }) => BotTask[];
  setStatus: (botId: string, status: BotStatus) => Bot;
  appendMessage: (params: AppendBotMessageParams) => BotMessageRecord;
  updateMessage: (params: UpdateBotMessageParams) => BotMessageRecord;
  createTask: (params: CreateBotTaskParams) => BotTask;
  updateTaskStatus: (params: { id: string; status: BotTask['status'] }) => BotTask;
};

/**
 * Create a bot manager bound to an open SQLite driver.
 * The returned functions are synchronous and emit bridge events on state changes.
 */
export function createBotManager(db: ISqliteDriver): BotManager {
  const requireBot = (id: string): BotRow => {
    const row = db.prepare('SELECT * FROM bots WHERE id = ?').get(id) as BotRow | undefined;
    if (!row) {
      throw new Error(`Bot not found: ${id}`);
    }
    return row;
  };

  const getBot = (id: string): Bot => rowToBot(requireBot(id));

  const insertMessageRow = (params: {
    botId: string;
    role: BotRole;
    content: string;
    taskId?: string;
    kind?: BotMessageKind;
    meta?: BotMessageMeta;
    createdAt: number;
  }): BotMessageRecord => {
    const id = uuid(36);
    const kind = params.kind ?? 'text';
    const metaJson = params.meta === undefined ? null : JSON.stringify(params.meta);
    db.prepare(
      `INSERT INTO bot_messages (id, bot_id, role, content, task_id, kind, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, params.botId, params.role, params.content, params.taskId ?? null, kind, metaJson, params.createdAt);
    return {
      id,
      bot_id: params.botId,
      role: params.role,
      content: params.content,
      ...(params.taskId !== undefined ? { task_id: params.taskId } : {}),
      kind,
      ...(params.meta !== undefined ? { meta: params.meta } : {}),
      created_at: params.createdAt,
    };
  };

  const insertTaskRow = (params: {
    id: string;
    botId: string;
    title: string;
    status: BotTask['status'];
    createdAt: number;
  }): BotTask => {
    db.prepare(
      `INSERT INTO bot_tasks (id, bot_id, title, status, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(params.id, params.botId, params.title, params.status, params.createdAt);
    return {
      id: params.id,
      bot_id: params.botId,
      title: params.title,
      status: params.status,
      created_at: params.createdAt,
    };
  };

  const touchBot = (botId: string, timestamp: number): void => {
    db.prepare('UPDATE bots SET last_message_at = ?, updated_at = ? WHERE id = ?').run(timestamp, timestamp, botId);
  };

  const list: BotManager['list'] = () => {
    const rows = db
      .prepare('SELECT * FROM bots ORDER BY pinned DESC, updated_at DESC, created_at DESC')
      .all() as BotRow[];
    return rows.map(rowToBot);
  };

  const create: BotManager['create'] = (params) => {
    const id = uuid(36);
    const now = Date.now();
    db.prepare(
      `INSERT INTO bots (id, name, emoji, label, goal, model_id, workspace, status, pinned, hidden, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', 0, 0, NULL, ?, ?)`
    ).run(
      id,
      params.name,
      params.emoji,
      params.label ?? null,
      params.goal,
      params.model_id ?? null,
      normalizeWorkspace(params.workspace),
      now,
      now
    );
    return getBot(id);
  };

  const update: BotManager['update'] = (params) => {
    const existing = requireBot(params.id);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    if (params.name !== undefined) set('name', params.name);
    if (params.emoji !== undefined) set('emoji', params.emoji);
    if ('label' in params) set('label', params.label ?? null);
    if (params.goal !== undefined) set('goal', params.goal);
    if ('model_id' in params) set('model_id', params.model_id ?? null);
    if ('workspace' in params) set('workspace', normalizeWorkspace(params.workspace));
    if (params.status !== undefined) {
      if (!BOT_STATUSES.has(params.status)) {
        throw new Error(`Invalid bot status: ${String(params.status)}`);
      }
      set('status', params.status);
    }
    if (params.pinned !== undefined) set('pinned', params.pinned ? 1 : 0);
    if (params.hidden !== undefined) set('hidden', params.hidden ? 1 : 0);
    if ('last_message_at' in params) set('last_message_at', params.last_message_at ?? null);

    const now = Date.now();
    set('updated_at', now);
    values.push(params.id);
    db.prepare(`UPDATE bots SET ${sets.join(', ')} WHERE id = ?`).run(...values);

    const updated = getBot(params.id);
    if (existing.status !== updated.status) {
      ipcBridge.bots.statusChanged.emit({ botId: updated.id, status: updated.status });
    }
    return updated;
  };

  const remove: BotManager['delete'] = ({ id }) => {
    db.transaction(() => {
      db.prepare('DELETE FROM bot_messages WHERE bot_id = ?').run(id);
      db.prepare('DELETE FROM bot_tasks WHERE bot_id = ?').run(id);
      db.prepare('DELETE FROM bots WHERE id = ?').run(id);
    })();
  };

  const getMessages: BotManager['getMessages'] = ({ botId, limit }) => {
    if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
      const rows = db
        .prepare(
          `SELECT * FROM bot_messages WHERE bot_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?`
        )
        .all(botId, Math.floor(limit)) as BotMessageRow[];
      return rows.toReversed().map(rowToMessage);
    }
    const rows = db
      .prepare(
        `SELECT * FROM bot_messages WHERE bot_id = ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(botId) as BotMessageRow[];
    return rows.map(rowToMessage);
  };

  const getTasks: BotManager['getTasks'] = ({ botId }) => {
    const rows = db
      .prepare(
        `SELECT * FROM bot_tasks WHERE bot_id = ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(botId) as BotTaskRow[];
    return rows.map(rowToTask);
  };

  const setStatus: BotManager['setStatus'] = (botId, status) => {
    if (!BOT_STATUSES.has(status)) {
      throw new Error(`Invalid bot status: ${String(status)}`);
    }
    const existing = requireBot(botId);
    if (existing.status === status) {
      return rowToBot(existing);
    }
    const now = Date.now();
    db.prepare('UPDATE bots SET status = ?, updated_at = ? WHERE id = ?').run(status, now, botId);
    const updated = getBot(botId);
    ipcBridge.bots.statusChanged.emit({ botId: updated.id, status: updated.status });
    return updated;
  };

  const getMessage: BotManager['getMessage'] = ({ id }) => {
    const row = db.prepare('SELECT * FROM bot_messages WHERE id = ?').get(id) as BotMessageRow | undefined;
    return row ? rowToMessage(row) : null;
  };

  const appendMessage: BotManager['appendMessage'] = (params) => {
    const message = db.transaction(() => {
      requireBot(params.botId);
      const now = Date.now();
      const created = insertMessageRow({
        botId: params.botId,
        role: params.role,
        content: params.content,
        taskId: params.taskId,
        ...(params.kind !== undefined ? { kind: params.kind } : {}),
        ...(params.meta !== undefined ? { meta: params.meta } : {}),
        createdAt: now,
      });
      touchBot(params.botId, now);
      return created;
    })();
    ipcBridge.bots.messagesChanged.emit({ botId: params.botId });
    return message;
  };

  const updateMessage: BotManager['updateMessage'] = (params) => {
    const existing = getMessage({ id: params.id });
    if (!existing) {
      throw new Error(`Bot message not found: ${params.id}`);
    }
    const sets: string[] = [];
    const values: unknown[] = [];
    if (params.kind !== undefined) {
      sets.push('kind = ?');
      values.push(params.kind);
    }
    if (params.meta !== undefined) {
      sets.push('meta = ?');
      values.push(JSON.stringify(params.meta));
    }
    if (sets.length > 0) {
      values.push(params.id);
      db.prepare(`UPDATE bot_messages SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    }
    const updated = getMessage({ id: params.id });
    if (!updated) {
      throw new Error(`Bot message not found: ${params.id}`);
    }
    ipcBridge.bots.messagesChanged.emit({ botId: updated.bot_id });
    return updated;
  };

  const createTask: BotManager['createTask'] = (params) => {
    requireBot(params.botId);
    const status = params.status ?? 'queued';
    if (!BOT_TASK_STATUSES.has(status)) {
      throw new Error(`Invalid bot task status: ${String(status)}`);
    }
    return insertTaskRow({
      id: params.id ?? uuid(36),
      botId: params.botId,
      title: params.title,
      status,
      createdAt: Date.now(),
    });
  };

  const updateTaskStatus: BotManager['updateTaskStatus'] = ({ id, status }) => {
    if (!BOT_TASK_STATUSES.has(status)) {
      throw new Error(`Invalid bot task status: ${String(status)}`);
    }
    const existing = db.prepare('SELECT * FROM bot_tasks WHERE id = ?').get(id) as BotTaskRow | undefined;
    if (!existing) {
      throw new Error(`Bot task not found: ${id}`);
    }
    db.prepare('UPDATE bot_tasks SET status = ? WHERE id = ?').run(status, id);
    return rowToTask({ ...existing, status });
  };

  const sendMessage: BotManager['sendMessage'] = ({ botId, content }) => {
    const result = db.transaction(() => {
      requireBot(botId);
      const now = Date.now();
      const userMessage = insertMessageRow({
        botId,
        role: 'user',
        content,
        createdAt: now,
      });
      const ackMessage = insertMessageRow({
        botId,
        role: 'bot',
        content: `Echo: ${content}`,
        createdAt: now,
      });
      const taskId = uuid(36);
      insertTaskRow({
        id: taskId,
        botId,
        title: buildTaskTitle(content),
        status: 'queued',
        createdAt: now,
      });
      touchBot(botId, now);
      return { ackMessageId: ackMessage.id, taskId, userMessageId: userMessage.id };
    })();
    ipcBridge.bots.messagesChanged.emit({ botId });
    return { ackMessageId: result.ackMessageId, taskId: result.taskId };
  };

  return {
    list,
    create,
    update,
    delete: remove,
    getMessages,
    getMessage,
    sendMessage,
    getTasks,
    setStatus,
    appendMessage,
    updateMessage,
    createTask,
    updateTaskStatus,
  };
}

let defaultManagerPromise: Promise<BotManager> | null = null;
let defaultDriver: ISqliteDriver | null = null;

async function openDefaultManager(): Promise<BotManager> {
  const dbPath = resolveLegacyDatabasePath();
  ensureDirectory(path.dirname(dbPath));
  const { BetterSqlite3Driver } = await import('@process/services/database/drivers/BetterSqlite3Driver');
  const driver = new BetterSqlite3Driver(dbPath);
  try {
    initSchema(driver);
    const currentVersion = getDatabaseVersion(driver);
    if (currentVersion < CURRENT_DB_VERSION) {
      runMigrations(driver, currentVersion, CURRENT_DB_VERSION);
      setDatabaseVersion(driver, CURRENT_DB_VERSION);
    }
    defaultDriver = driver;
    return createBotManager(driver);
  } catch (error) {
    driver.close();
    throw error;
  }
}

/**
 * Get the process-wide bot manager, lazily opening and migrating the local database.
 */
export function getBotManager(): Promise<BotManager> {
  if (!defaultManagerPromise) {
    defaultManagerPromise = openDefaultManager().catch((error: unknown) => {
      defaultManagerPromise = null;
      throw error;
    });
  }
  return defaultManagerPromise;
}

/**
 * Get the process-wide bot database connection after ensuring the local
 * database has been opened and migrated.
 */
export async function getBotDatabase(): Promise<ISqliteDriver> {
  await getBotManager();
  if (!defaultDriver) {
    throw new Error('Bot database is not available');
  }
  return defaultDriver;
}

/**
 * Close the process-wide bot database connection (primarily for shutdown/tests).
 */
export function closeBotManager(): void {
  defaultManagerPromise = null;
  defaultDriver?.close();
  defaultDriver = null;
}
