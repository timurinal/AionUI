/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import {
  computeNextRunAt,
  createSchedulerService,
  formatScheduledContent,
  type SchedulerOrchestrator,
  type SchedulerService,
} from '@process/services/bots/schedulerService';
import { initSchema } from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const drivers: TestSqliteDriver[] = [];

const createHarness = () => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  const manager: BotManager = createBotManager(driver);
  const bot = manager.create({ name: 'Planner', emoji: '🗓️', goal: 'Plan work' });
  let current = new Date(2026, 0, 5, 8, 0, 0).getTime();
  const now = (): number => current;
  const setNow = (value: number): void => {
    current = value;
  };
  const sendMessage = vi.fn(async (_params: { botId: string; content: string }) => ({
    ackMessageId: 'ack-1',
    taskId: 'task-1',
  }));
  const orchestrator: SchedulerOrchestrator = { sendMessage };
  const scheduler: SchedulerService = createSchedulerService({
    db: driver,
    orchestrator,
    now,
  });
  return { driver, manager, bot, now, setNow, sendMessage, scheduler };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('schedulerService', () => {
  it('creates, lists, updates, validates and deletes schedules', () => {
    const { bot, now, setNow, scheduler } = createHarness();
    const changed = vi.spyOn(ipcBridge.bots.schedulesChanged, 'emit').mockImplementation(() => {});
    const createdAt = now();
    const created = scheduler.createSchedule({
      botId: bot.id,
      name: 'Morning brief',
      cronExpr: '0 9 * * *',
      prompt: 'Check inbox',
    });

    expect(created).toMatchObject({
      bot_id: bot.id,
      name: 'Morning brief',
      cron_expr: '0 9 * * *',
      prompt: 'Check inbox',
      enabled: true,
      created_at: createdAt,
      updated_at: createdAt,
    });
    expect(created.last_run_at).toBeUndefined();
    expect(created.next_run_at).toBe(computeNextRunAt('0 9 * * *', createdAt));
    expect(changed).toHaveBeenCalledWith({ botId: bot.id });
    expect(scheduler.listSchedules({ botId: bot.id })).toEqual([created]);

    expect(() =>
      scheduler.createSchedule({ botId: bot.id, name: 'Bad', cronExpr: 'not a cron', prompt: 'Run' })
    ).toThrow(/Invalid cron expression/);
    expect(() => scheduler.createSchedule({ botId: bot.id, name: ' ', cronExpr: '* * * * *', prompt: 'Run' })).toThrow(
      /name is required/
    );
    expect(() =>
      scheduler.createSchedule({ botId: bot.id, name: 'Empty prompt', cronExpr: '* * * * *', prompt: ' ' })
    ).toThrow(/prompt is required/);
    expect(() =>
      scheduler.createSchedule({ botId: 'missing', name: 'X', cronExpr: '* * * * *', prompt: 'Run' })
    ).toThrow(/Bot not found/);

    setNow(createdAt + 60_000);
    const renamed = scheduler.updateSchedule({ id: created.id, name: 'Daily brief' });
    expect(renamed.name).toBe('Daily brief');
    expect(renamed.next_run_at).toBe(created.next_run_at);

    const recron = scheduler.updateSchedule({ id: created.id, cronExpr: '30 10 * * *' });
    expect(recron.cron_expr).toBe('30 10 * * *');
    expect(recron.next_run_at).toBe(computeNextRunAt('30 10 * * *', createdAt + 60_000));
    expect(() => scheduler.updateSchedule({ id: created.id, cronExpr: 'bad cron' })).toThrow(/Invalid cron expression/);

    const disabled = scheduler.updateSchedule({ id: created.id, enabled: false });
    expect(disabled.enabled).toBe(false);
    const advancedNow = createdAt + 3 * 24 * 60 * 60 * 1000;
    setNow(advancedNow);
    const reenabled = scheduler.updateSchedule({ id: created.id, enabled: true });
    expect(reenabled.enabled).toBe(true);
    expect(reenabled.next_run_at).toBe(computeNextRunAt('30 10 * * *', advancedNow));

    scheduler.deleteSchedule({ id: created.id });
    expect(scheduler.listSchedules({ botId: bot.id })).toEqual([]);
    expect(changed).toHaveBeenLastCalledWith({ botId: bot.id });
  });

  it('fires due schedules once per occurrence, advances timestamps and respects enabled/delete', async () => {
    const { bot, now, setNow, sendMessage, scheduler } = createHarness();
    vi.spyOn(ipcBridge.bots.schedulesChanged, 'emit').mockImplementation(() => {});
    const schedule = scheduler.createSchedule({
      botId: bot.id,
      name: 'Morning brief',
      cronExpr: '0 9 * * *',
      prompt: 'Check inbox',
    });
    const dueAt = schedule.next_run_at!;

    setNow(dueAt - 1000);
    await scheduler.tick();
    expect(sendMessage).not.toHaveBeenCalled();

    setNow(dueAt);
    await scheduler.tick();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      botId: bot.id,
      content: formatScheduledContent('Morning brief', 'Check inbox'),
    });
    const afterRun = scheduler.listSchedules({ botId: bot.id })[0];
    expect(afterRun.last_run_at).toBe(dueAt);
    expect(afterRun.next_run_at).toBe(computeNextRunAt('0 9 * * *', dueAt));

    await scheduler.tick();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    const disabled = scheduler.createSchedule({
      botId: bot.id,
      name: 'Disabled job',
      cronExpr: '0 10 * * *',
      prompt: 'Do not run',
    });
    scheduler.updateSchedule({ id: disabled.id, enabled: false });
    setNow(disabled.next_run_at!);
    await scheduler.tick();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    const deleted = scheduler.createSchedule({
      botId: bot.id,
      name: 'Deleted job',
      cronExpr: '0 11 * * *',
      prompt: 'Never runs',
    });
    scheduler.deleteSchedule({ id: deleted.id });
    setNow(deleted.next_run_at!);
    await scheduler.tick();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(now()).toBe(deleted.next_run_at!);
  });

  it('starts a periodic tick loop and stops cleanly', async () => {
    vi.useFakeTimers();
    const { bot, setNow, sendMessage, scheduler } = createHarness();
    vi.spyOn(ipcBridge.bots.schedulesChanged, 'emit').mockImplementation(() => {});
    const schedule = scheduler.createSchedule({
      botId: bot.id,
      name: 'Loop job',
      cronExpr: '0 9 * * *',
      prompt: 'Tick',
    });
    setNow(schedule.next_run_at!);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
