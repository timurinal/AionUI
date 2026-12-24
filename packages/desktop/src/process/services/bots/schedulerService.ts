/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { uuid } from '@/common/utils';
import type { BotSchedule } from '@/common/types/bot';
import { CronExpressionParser } from 'cron-parser';
import type { ISqliteDriver } from '@process/services/database/drivers/ISqliteDriver';
import type { BotOrchestrator } from './botOrchestrator';

export const DEFAULT_SCHEDULE_TICK_MS = 30_000;
export const SCHEDULE_MARKER_PREFIX = '[scheduled:';

type ScheduleRow = {
  id: string;
  bot_id: string;
  name: string;
  cron_expr: string;
  prompt: string;
  enabled: number;
  last_run_at: number | null;
  next_run_at: number | null;
  created_at: number;
  updated_at: number;
};

export type SchedulerOrchestrator = Pick<BotOrchestrator, 'sendMessage'>;

export type SchedulerServiceDeps = {
  db: ISqliteDriver;
  orchestrator?: SchedulerOrchestrator;
  getOrchestrator?: () => Promise<SchedulerOrchestrator>;
  now?: () => number;
  tickIntervalMs?: number;
  logger?: Pick<Console, 'warn' | 'error'>;
};

export type CreateScheduleParams = {
  botId: string;
  name: string;
  cronExpr: string;
  prompt: string;
  enabled?: boolean;
};

export type UpdateScheduleParams = {
  id: string;
  name?: string;
  cronExpr?: string;
  prompt?: string;
  enabled?: boolean;
};

export type SchedulerService = {
  listSchedules: (params: { botId: string }) => BotSchedule[];
  createSchedule: (params: CreateScheduleParams) => BotSchedule;
  updateSchedule: (params: UpdateScheduleParams) => BotSchedule;
  deleteSchedule: (params: { id: string }) => void;
  tick: () => Promise<void>;
  start: () => void;
  stop: () => void;
};

const rowToSchedule = (row: ScheduleRow): BotSchedule => ({
  id: row.id,
  bot_id: row.bot_id,
  name: row.name,
  cron_expr: row.cron_expr,
  prompt: row.prompt,
  enabled: row.enabled === 1,
  ...(row.last_run_at !== null ? { last_run_at: row.last_run_at } : {}),
  ...(row.next_run_at !== null ? { next_run_at: row.next_run_at } : {}),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/**
 * Validate a cron expression and return its normalized form.
 */
export function validateCronExpression(cronExpr: string): string {
  const trimmed = cronExpr.trim();
  if (!trimmed) {
    throw new Error('Cron expression is required');
  }
  try {
    CronExpressionParser.parse(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid cron expression "${trimmed}": ${detail}`);
  }
  return trimmed;
}

/**
 * Compute the next occurrence (epoch ms) for a cron expression from a timestamp
 * in the system local timezone.
 */
export function computeNextRunAt(cronExpr: string, fromMs: number): number {
  const trimmed = validateCronExpression(cronExpr);
  try {
    const interval = CronExpressionParser.parse(trimmed, { currentDate: new Date(fromMs) });
    return interval.next().toDate().getTime();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid cron expression "${trimmed}": ${detail}`);
  }
}

/**
 * Build the user-visible content for a scheduled task run.
 */
export function formatScheduledContent(name: string, prompt: string): string {
  return `${SCHEDULE_MARKER_PREFIX} ${name}] ${prompt}`;
}

/**
 * Create a scheduler service backed by the bot database.
 */
export function createSchedulerService(deps: SchedulerServiceDeps): SchedulerService {
  const { db } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const logger = deps.logger ?? console;
  const tickIntervalMs =
    deps.tickIntervalMs !== undefined && Number.isFinite(deps.tickIntervalMs) && deps.tickIntervalMs > 0
      ? deps.tickIntervalMs
      : DEFAULT_SCHEDULE_TICK_MS;
  const defaultGetOrchestrator =
    deps.getOrchestrator ??
    (async (): Promise<SchedulerOrchestrator> => {
      const { getBotOrchestrator } = await import('./botBridge');
      return await getBotOrchestrator();
    });
  const resolveOrchestrator = async (): Promise<SchedulerOrchestrator> => {
    if (deps.orchestrator) return deps.orchestrator;
    return await defaultGetOrchestrator();
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;

  const requireRow = (id: string): ScheduleRow => {
    const row = db.prepare('SELECT * FROM bot_schedules WHERE id = ?').get(id) as ScheduleRow | undefined;
    if (!row) {
      throw new Error(`Schedule not found: ${id}`);
    }
    return row;
  };

  const requireBot = (botId: string): void => {
    const row = db.prepare('SELECT id FROM bots WHERE id = ?').get(botId) as { id: string } | undefined;
    if (!row) {
      throw new Error(`Bot not found: ${botId}`);
    }
  };

  const emitSchedulesChanged = (botId: string): void => {
    ipcBridge.bots.schedulesChanged.emit({ botId });
  };

  const listSchedules: SchedulerService['listSchedules'] = ({ botId }) => {
    const rows = db
      .prepare(
        `SELECT * FROM bot_schedules WHERE bot_id = ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(botId) as ScheduleRow[];
    return rows.map(rowToSchedule);
  };

  const createSchedule: SchedulerService['createSchedule'] = (params) => {
    requireBot(params.botId);
    const name = params.name.trim();
    if (!name) {
      throw new Error('Schedule name is required');
    }
    const prompt = params.prompt.trim();
    if (!prompt) {
      throw new Error('Schedule prompt is required');
    }
    const cronExpr = validateCronExpression(params.cronExpr);
    const timestamp = now();
    const nextRunAt = computeNextRunAt(cronExpr, timestamp);
    const enabled = params.enabled ?? true;
    const id = uuid(36);
    db.prepare(
      `INSERT INTO bot_schedules
        (id, bot_id, name, cron_expr, prompt, enabled, last_run_at, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
    ).run(id, params.botId, name, cronExpr, prompt, enabled ? 1 : 0, nextRunAt, timestamp, timestamp);
    const created = rowToSchedule(requireRow(id));
    emitSchedulesChanged(created.bot_id);
    return created;
  };

  const updateSchedule: SchedulerService['updateSchedule'] = (params) => {
    const existing = requireRow(params.id);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    let nextCronExpr = existing.cron_expr;
    let cronChanged = false;
    if (params.name !== undefined) {
      const name = params.name.trim();
      if (!name) {
        throw new Error('Schedule name is required');
      }
      set('name', name);
    }
    if (params.cronExpr !== undefined) {
      const cronExpr = validateCronExpression(params.cronExpr);
      if (cronExpr !== existing.cron_expr) {
        cronChanged = true;
      }
      nextCronExpr = cronExpr;
      set('cron_expr', cronExpr);
    }
    if (params.prompt !== undefined) {
      const prompt = params.prompt.trim();
      if (!prompt) {
        throw new Error('Schedule prompt is required');
      }
      set('prompt', prompt);
    }
    let nextEnabled = existing.enabled === 1;
    if (params.enabled !== undefined) {
      nextEnabled = params.enabled;
      set('enabled', params.enabled ? 1 : 0);
    }

    const timestamp = now();
    const wasEnabled = existing.enabled === 1;
    const shouldRecomputeNext =
      cronChanged || (!wasEnabled && nextEnabled) || (nextEnabled && existing.next_run_at === null);
    if (cronChanged) {
      set('next_run_at', computeNextRunAt(nextCronExpr, timestamp));
    } else if (shouldRecomputeNext) {
      set('next_run_at', computeNextRunAt(nextCronExpr, timestamp));
    }
    set('updated_at', timestamp);

    values.push(params.id);
    db.prepare(`UPDATE bot_schedules SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    const updated = rowToSchedule(requireRow(params.id));
    emitSchedulesChanged(updated.bot_id);
    return updated;
  };

  const deleteSchedule: SchedulerService['deleteSchedule'] = ({ id }) => {
    const row = db.prepare('SELECT bot_id FROM bot_schedules WHERE id = ?').get(id) as { bot_id: string } | undefined;
    if (!row) return;
    db.prepare('DELETE FROM bot_schedules WHERE id = ?').run(id);
    emitSchedulesChanged(row.bot_id);
  };

  const tick: SchedulerService['tick'] = async () => {
    const timestamp = now();
    const dueRows = db
      .prepare(
        `SELECT * FROM bot_schedules
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC, created_at ASC`
      )
      .all(timestamp) as ScheduleRow[];
    if (dueRows.length === 0) return;

    let orchestrator: SchedulerOrchestrator | null = null;
    for (const due of dueRows) {
      // Re-read before firing so deletions or edits cancel a stale due row.
      const current = db.prepare('SELECT * FROM bot_schedules WHERE id = ?').get(due.id) as ScheduleRow | undefined;
      if (!current || current.enabled !== 1 || current.next_run_at === null || current.next_run_at > timestamp) {
        continue;
      }
      let nextRunAt: number;
      try {
        nextRunAt = computeNextRunAt(current.cron_expr, timestamp);
      } catch (error) {
        logger.warn(`[scheduler] Skipping schedule ${current.id} with invalid cron expression:`, error);
        continue;
      }
      const result = db
        .prepare(
          `UPDATE bot_schedules
           SET last_run_at = ?, next_run_at = ?, updated_at = ?
           WHERE id = ? AND next_run_at = ? AND enabled = 1`
        )
        .run(timestamp, nextRunAt, timestamp, current.id, due.next_run_at);
      if (Number(result.changes) === 0) {
        continue;
      }
      emitSchedulesChanged(current.bot_id);
      try {
        if (!orchestrator) {
          orchestrator = await resolveOrchestrator();
        }
        await orchestrator.sendMessage({
          botId: current.bot_id,
          content: formatScheduledContent(current.name, current.prompt),
        });
      } catch (error) {
        logger.warn('[scheduler] Failed to run scheduled task:', error);
      }
    }
  };

  const runTick = async (): Promise<void> => {
    if (ticking) return;
    ticking = true;
    try {
      await tick();
    } catch (error) {
      logger.error('[scheduler] Tick failed:', error);
    } finally {
      ticking = false;
    }
  };

  const start: SchedulerService['start'] = () => {
    if (timer) return;
    void runTick();
    timer = setInterval(() => {
      void runTick();
    }, tickIntervalMs);
    timer.unref?.();
  };

  const stop: SchedulerService['stop'] = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  };

  return {
    listSchedules,
    createSchedule,
    updateSchedule,
    deleteSchedule,
    tick,
    start,
    stop,
  };
}

let defaultSchedulerPromise: Promise<SchedulerService> | null = null;

async function openDefaultScheduler(): Promise<SchedulerService> {
  const { getBotDatabase } = await import('./botManager');
  const db = await getBotDatabase();
  return createSchedulerService({
    db,
    getOrchestrator: async () => {
      const { getBotOrchestrator } = await import('./botBridge');
      return await getBotOrchestrator();
    },
  });
}

/**
 * Get the process-wide scheduler service.
 */
export function getSchedulerService(): Promise<SchedulerService> {
  if (!defaultSchedulerPromise) {
    defaultSchedulerPromise = openDefaultScheduler().catch((error: unknown) => {
      defaultSchedulerPromise = null;
      throw error;
    });
  }
  return defaultSchedulerPromise;
}

export async function startSchedules(): Promise<void> {
  const scheduler = await getSchedulerService();
  scheduler.start();
}

export function stopSchedules(): void {
  if (defaultSchedulerPromise) {
    void defaultSchedulerPromise.then((scheduler) => scheduler.stop()).catch((): void => {});
  }
  defaultSchedulerPromise = null;
}
