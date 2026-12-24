/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import { initSchema } from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

describe('botManager', () => {
  let driver: TestSqliteDriver;
  let manager: BotManager;

  beforeEach(() => {
    driver = new TestSqliteDriver();
    initSchema(driver);
    manager = createBotManager(driver);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    driver.close();
  });

  it('creates, lists, updates and deletes bots', () => {
    const bot = manager.create({
      name: 'Researcher',
      emoji: '🔍',
      label: 'Scout',
      goal: 'Find reliable facts',
      model_id: 'model-1',
    });

    expect(bot).toMatchObject({
      name: 'Researcher',
      emoji: '🔍',
      label: 'Scout',
      goal: 'Find reliable facts',
      model_id: 'model-1',
      status: 'idle',
      pinned: false,
      hidden: false,
    });
    expect(bot.id).toBeTruthy();
    expect(bot.created_at).toBeTypeOf('number');

    const second = manager.create({ name: 'Writer', emoji: '✍️', goal: 'Write clear copy' });
    expect(second.label).toBeUndefined();
    expect(second.model_id).toBeUndefined();
    expect(
      manager
        .list()
        .map((item) => item.id)
        .toSorted()
    ).toEqual([bot.id, second.id].toSorted());

    const updated = manager.update({
      id: bot.id,
      name: 'Researcher 2',
      label: undefined,
      pinned: true,
      status: 'working',
    });
    expect(updated).toMatchObject({
      id: bot.id,
      name: 'Researcher 2',
      goal: 'Find reliable facts',
      model_id: 'model-1',
      pinned: true,
      status: 'working',
    });
    expect(updated.label).toBeUndefined();
    expect(manager.list()[0].id).toBe(bot.id);

    manager.delete({ id: bot.id });
    expect(manager.list().map((item) => item.id)).toEqual([second.id]);
  });

  it('persists, updates and clears the optional workspace path', () => {
    const bot = manager.create({
      name: 'Coder',
      emoji: '💻',
      goal: 'Write code',
      workspace: '  /tmp/project  ',
    });

    expect(bot.workspace).toBe('/tmp/project');
    expect(manager.list().find((item) => item.id === bot.id)?.workspace).toBe('/tmp/project');

    const updated = manager.update({ id: bot.id, workspace: '/tmp/other' });
    expect(updated.workspace).toBe('/tmp/other');

    const cleared = manager.update({ id: bot.id, workspace: '' });
    expect(cleared.workspace).toBeUndefined();
    expect(manager.list().find((item) => item.id === bot.id)?.workspace).toBeUndefined();
  });

  it('emits statusChanged only on actual status transitions', () => {
    const emit = vi.spyOn(ipcBridge.bots.statusChanged, 'emit').mockImplementation(() => {});
    const bot = manager.create({ name: 'Planner', emoji: '🧭', goal: 'Plan work' });

    manager.setStatus(bot.id, 'thinking');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ botId: bot.id, status: 'thinking' });

    manager.setStatus(bot.id, 'thinking');
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('stores user message, echo ack and queued task on sendMessage', () => {
    const messagesChanged = vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});
    const bot = manager.create({ name: 'Researcher', emoji: '🔍', goal: 'Find facts' });

    const result = manager.sendMessage({ botId: bot.id, content: 'Summarize the docs' });

    expect(result.ackMessageId).toBeTruthy();
    expect(result.taskId).toBeTruthy();

    const messages = manager.getMessages({ botId: bot.id });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ bot_id: bot.id, role: 'user', content: 'Summarize the docs' });
    expect(messages[1]).toMatchObject({
      id: result.ackMessageId,
      bot_id: bot.id,
      role: 'bot',
      content: 'Echo: Summarize the docs',
    });
    expect(messagesChanged).toHaveBeenCalledWith({ botId: bot.id });

    const tasks = manager.getTasks({ botId: bot.id });
    expect(tasks).toEqual([
      expect.objectContaining({
        id: result.taskId,
        bot_id: bot.id,
        title: 'Summarize the docs',
        status: 'queued',
      }),
    ]);

    const refreshed = manager.list().find((item) => item.id === bot.id);
    expect(refreshed?.last_message_at).toBeTypeOf('number');
  });

  it('appends messages, emits messagesChanged and honors message limits', () => {
    const messagesChanged = vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});
    const bot = manager.create({ name: 'Writer', emoji: '✍️', goal: 'Write' });

    manager.appendMessage({ botId: bot.id, role: 'user', content: 'one' });
    const second = manager.appendMessage({ botId: bot.id, role: 'bot', content: 'two' });
    manager.appendMessage({ botId: bot.id, role: 'user', content: 'three' });
    manager.appendMessage({ botId: bot.id, role: 'bot', content: 'four' });

    expect(messagesChanged).toHaveBeenCalledTimes(4);
    expect(messagesChanged).toHaveBeenLastCalledWith({ botId: bot.id });

    expect(manager.getMessages({ botId: bot.id }).map((message) => message.content)).toEqual([
      'one',
      'two',
      'three',
      'four',
    ]);
    expect(manager.getMessages({ botId: bot.id, limit: 2 }).map((message) => message.content)).toEqual([
      'three',
      'four',
    ]);
    expect(manager.getMessages({ botId: bot.id }).some((message) => message.id === second.id)).toBe(true);
  });

  it('deletes related messages and tasks with the bot', () => {
    const bot = manager.create({ name: 'Cleaner', emoji: '🧹', goal: 'Clean up' });
    manager.sendMessage({ botId: bot.id, content: 'Delete me later' });

    manager.delete({ id: bot.id });

    expect(manager.list()).toEqual([]);
    expect(manager.getMessages({ botId: bot.id })).toEqual([]);
    expect(manager.getTasks({ botId: bot.id })).toEqual([]);
  });

  it('exposes task creation and status updates', () => {
    const bot = manager.create({ name: 'Worker', emoji: '🛠️', goal: 'Work' });
    const task = manager.createTask({ botId: bot.id, title: 'Do something' });
    expect(task).toMatchObject({ bot_id: bot.id, title: 'Do something', status: 'queued' });

    const updated = manager.updateTaskStatus({ id: task.id, status: 'running' });
    expect(updated).toMatchObject({ id: task.id, status: 'running' });
    expect(manager.getTasks({ botId: bot.id })[0].status).toBe('running');
  });

  it('throws when operating on a missing bot', () => {
    expect(() => manager.setStatus('missing-bot', 'idle')).toThrow('Bot not found: missing-bot');
    expect(() => manager.update({ id: 'missing-bot', name: 'Nope' })).toThrow('Bot not found: missing-bot');
    expect(() => manager.sendMessage({ botId: 'missing-bot', content: 'hello' })).toThrow('Bot not found: missing-bot');
  });
});
