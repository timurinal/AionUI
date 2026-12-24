/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import { resolveActionCard } from '@process/services/bots/actionCardService';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import { initSchema } from '@process/services/database/schema';
import { createEmailManager, type EmailConfigInput, type EmailManager } from '@process/services/email/emailManager';
import type {
  EmailConnector,
  EmailConnectorConfig,
  EmailConnectorDeps,
  EmailSummary,
  EmailVerifyResult,
} from '@process/services/email/emailConnector';
import { createVaultService, type VaultCrypto, type VaultService } from '@process/services/vault/vaultService';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const createFakeCrypto = (): VaultCrypto => ({
  isEncryptionAvailable: () => true,
  encryptString: (plainText) => Buffer.from(`cipher:${Buffer.from(plainText, 'utf8').toString('base64')}`),
  decryptString: (encrypted) => {
    const text = Buffer.from(encrypted).toString('utf8');
    return Buffer.from(text.slice('cipher:'.length), 'base64').toString('utf8');
  },
});

const makeSummary = (uid: number, subject = `Subject ${uid}`): EmailSummary => ({
  uid,
  messageId: `<message-${uid}@example.com>`,
  from: 'Alice <alice@example.com>',
  to: 'Bot <bot@example.com>',
  subject,
  date: '2026-01-02T03:04:05.000Z',
  snippet: `Snippet ${uid}`,
  hasAttachments: false,
});

const makeEmailConfig = (overrides: Partial<EmailConfigInput> = {}): EmailConfigInput => ({
  enabled: true,
  imap: {
    host: 'imap.example.com',
    port: 993,
    secure: true,
    user: 'bot@example.com',
  },
  smtp: {
    host: 'smtp.example.com',
    port: 465,
    secure: true,
    user: 'bot@example.com',
  },
  pollIntervalSec: 45,
  ...overrides,
});

const createFakeConnector = (options: { verifyResult?: EmailVerifyResult; pollMessages?: EmailSummary[] } = {}) => {
  const startPolling = vi.fn();
  const stopPolling = vi.fn();
  const verifyConnection = vi.fn(async () => options.verifyResult ?? { imap: true, smtp: true });
  const pollOnce = vi.fn(async () => options.pollMessages ?? []);
  const listMessages = vi.fn(async () => options.pollMessages ?? []);
  const readMessage = vi.fn(async () => ({
    uid: 1,
    messageId: '<m1@example.com>',
    from: 'a@example.com',
    to: 'b@example.com',
    subject: 'Subject',
    date: '2026-01-02T03:04:05.000Z',
    bodyText: 'Body',
    truncated: false,
  }));
  const sendEmail = vi.fn(async () => ({ messageId: '<sent@example.com>' }));
  const connector: EmailConnector = {
    verifyConnection,
    pollOnce,
    listMessages,
    readMessage,
    sendEmail,
    startPolling,
    stopPolling,
  };
  return { connector, startPolling, stopPolling, verifyConnection, pollOnce, listMessages, readMessage, sendEmail };
};

const createConnectorFactory = (options: { verifyResult?: EmailVerifyResult; pollMessages?: EmailSummary[] } = {}) => {
  const records: Array<{
    config: EmailConnectorConfig;
    deps: EmailConnectorDeps;
    fake: ReturnType<typeof createFakeConnector>;
  }> = [];
  const factory = vi.fn((config: EmailConnectorConfig, deps: EmailConnectorDeps): EmailConnector => {
    const fake = createFakeConnector(options);
    records.push({ config, deps, fake });
    return fake.connector;
  });
  return { factory, records };
};

const drivers: TestSqliteDriver[] = [];

const createHarness = () => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  const botManager: BotManager = createBotManager(driver);
  const vault: VaultService = createVaultService(driver, createFakeCrypto());
  const createManager = (
    factory: ReturnType<typeof createConnectorFactory>['factory'],
    options: {
      onNewMessages?: (botId: string, messages: EmailSummary[]) => void | Promise<void>;
      sendToBot?: (params: { botId: string; content: string }) => Promise<unknown> | unknown;
    } = {}
  ): EmailManager =>
    createEmailManager({
      db: driver,
      vault,
      botManager,
      createConnector: factory,
      ...(options.onNewMessages ? { onNewMessages: options.onNewMessages } : {}),
      ...(options.sendToBot ? { sendToBot: options.sendToBot } : {}),
      now: () => 1_700_000_000_000,
    });
  return { driver, botManager, vault, createManager };
};

afterEach(() => {
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('emailManager', () => {
  it('stores credentials in the vault, preserves omitted passwords, and starts/stops polling', async () => {
    const { botManager, vault, createManager } = createHarness();
    const bot = botManager.create({ name: 'Mailer', emoji: '📮', goal: 'Handle mail' });
    const vaultChanged = vi.spyOn(ipcBridge.bots.vaultChanged, 'emit').mockImplementation(() => {});
    const { factory, records } = createConnectorFactory();
    const manager = createManager(factory);
    const config = makeEmailConfig();

    const firstResult = await manager.setEmailConfig({
      botId: bot.id,
      config,
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });
    expect(firstResult).toEqual({ imap: true, smtp: true });
    expect(records).toHaveLength(1);
    expect(records[0].config).toMatchObject({
      imap: { host: 'imap.example.com', port: 993, secure: true, auth: { user: 'bot@example.com' } },
      smtp: { host: 'smtp.example.com', port: 465, secure: true, auth: { user: 'bot@example.com' } },
      poll: { folder: 'INBOX', intervalSec: 45, sinceUidWatermark: true },
    });
    expect(records[0].fake.verifyConnection).toHaveBeenCalledTimes(1);
    expect(records[0].fake.startPolling).toHaveBeenCalledTimes(1);
    expect(vaultChanged).toHaveBeenCalledTimes(2);

    const items = vault.listVaultItems();
    expect(items.map((item) => [item.kind, item.label]).toSorted((a, b) => a[1].localeCompare(b[1]))).toEqual([
      ['login', `email-imap-${bot.id}`],
      ['login', `email-smtp-${bot.id}`],
    ]);
    const imapItem = items.find((item) => item.label === `email-imap-${bot.id}`);
    const smtpItem = items.find((item) => item.label === `email-smtp-${bot.id}`);
    expect(imapItem).toBeTruthy();
    expect(smtpItem).toBeTruthy();
    expect(vault.revealVaultItem(imapItem!.id)).toEqual({
      username: 'bot@example.com',
      password: 'imap-secret',
    });
    expect(vault.revealVaultItem(smtpItem!.id)).toEqual({
      username: 'bot@example.com',
      password: 'smtp-secret',
    });

    const stored = manager.getEmailConfig({ botId: bot.id });
    expect(stored).toMatchObject({
      enabled: true,
      imap: {
        host: 'imap.example.com',
        port: 993,
        secure: true,
        user: 'bot@example.com',
        vaultItemId: imapItem!.id,
      },
      smtp: {
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        user: 'bot@example.com',
        vaultItemId: smtpItem!.id,
      },
      pollIntervalSec: 45,
    });
    expect(stored).not.toHaveProperty('lastError');
    expect(JSON.stringify(stored)).not.toContain('imap-secret');
    expect(JSON.stringify(stored)).not.toContain('smtp-secret');

    // Partial update without passwords keeps both vault items and their secrets.
    const secondResult = await manager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig({
        imap: { ...config.imap, host: 'imap2.example.com' },
      }),
    });
    expect(secondResult).toEqual({ imap: true, smtp: true });
    expect(records).toHaveLength(2);
    expect(records[1].config.imap.host).toBe('imap2.example.com');
    expect(records[1].config.imap.auth.vaultItemId).toBe(imapItem!.id);
    expect(records[1].config.smtp.auth.vaultItemId).toBe(smtpItem!.id);
    expect(records[0].fake.stopPolling).toHaveBeenCalledTimes(1);
    expect(vault.listVaultItems()).toHaveLength(2);
    expect(vault.revealVaultItem(imapItem!.id).password).toBe('imap-secret');
    expect(vault.revealVaultItem(smtpItem!.id).password).toBe('smtp-secret');
    expect(vaultChanged).toHaveBeenCalledTimes(2);

    // Updating only the IMAP password updates the existing item in place.
    await manager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig(),
      imapPassword: 'new-imap-secret',
    });
    expect(vault.listVaultItems()).toHaveLength(2);
    expect(vault.revealVaultItem(imapItem!.id)).toEqual({
      username: 'bot@example.com',
      password: 'new-imap-secret',
    });
    expect(vault.revealVaultItem(smtpItem!.id).password).toBe('smtp-secret');
    expect(vaultChanged).toHaveBeenCalledTimes(3);

    // Disabling stops polling and does not restart it.
    const { factory: disabledFactory, records: disabledRecords } = createConnectorFactory();
    const disabledManager = createManager(disabledFactory);
    await disabledManager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig({ enabled: false }),
    });
    expect(disabledRecords).toHaveLength(1);
    expect(disabledRecords[0].fake.startPolling).not.toHaveBeenCalled();
    expect(manager.getEmailConfig({ botId: 'missing-bot' })).toBeNull();
    expect(manager.getEmailConfig({ botId: bot.id })?.enabled).toBe(false);
  });

  it('records verification failures as lastError without hiding the configuration', async () => {
    const { botManager, createManager } = createHarness();
    const bot = botManager.create({ name: 'Mailer', emoji: '📮', goal: 'Handle mail' });
    const { factory } = createConnectorFactory({
      verifyResult: { imap: false, smtp: true, detail: 'imap: authentication failed' },
    });
    const manager = createManager(factory);

    const result = await manager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig(),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });

    expect(result).toEqual({ imap: false, smtp: true, detail: 'imap: authentication failed' });
    expect(manager.getEmailConfig({ botId: bot.id })?.lastError).toBe('imap: authentication failed');
  });

  it('resumes polling for enabled rows after restart and appends new-email notes to bot chat', async () => {
    const { botManager, createManager } = createHarness();
    const bot = botManager.create({ name: 'Mailer', emoji: '📮', goal: 'Handle mail' });
    const disabledBot = botManager.create({ name: 'Quiet', emoji: '🔇', goal: 'Stay quiet' });
    vi.spyOn(ipcBridge.bots.vaultChanged, 'emit').mockImplementation(() => {});
    const messagesChanged = vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});

    const firstFactory = createConnectorFactory();
    const firstManager = createManager(firstFactory.factory);
    await firstManager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig(),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });
    await firstManager.setEmailConfig({
      botId: disabledBot.id,
      config: makeEmailConfig({ enabled: false }),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });
    firstManager.stopAll();
    expect(firstFactory.records[0].fake.stopPolling).toHaveBeenCalledTimes(1);

    const secondFactory = createConnectorFactory({
      pollMessages: [makeSummary(1, 'Hello'), makeSummary(2, 'Second')],
    });
    const secondManager = createManager(secondFactory.factory);
    await secondManager.startAll();

    expect(secondFactory.records).toHaveLength(1);
    expect(secondFactory.records[0].fake.startPolling).toHaveBeenCalledTimes(1);
    expect(secondFactory.records[0].deps.onNewMessages).toBeTypeOf('function');

    const polled = await secondManager.pollOnce(bot.id);
    expect(polled.map((message) => message.subject)).toEqual(['Hello', 'Second']);

    const messages = botManager.getMessages({ botId: bot.id });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      bot_id: bot.id,
      role: 'system',
      kind: 'text',
      content: 'New email (2): Hello; Second',
    });
    expect(messagesChanged).toHaveBeenCalledWith({ botId: bot.id });
    expect(botManager.list().find((item) => item.id === bot.id)?.last_message_at).toBeTypeOf('number');
  });

  it('persists triggerPrompt and sends new email summaries to the bot only when configured', async () => {
    const { botManager, createManager } = createHarness();
    const bot = botManager.create({ name: 'Inbox bot', emoji: '📬', goal: 'Triage mail' });

    const noTriggerFactory = createConnectorFactory({ pollMessages: [makeSummary(1, 'No trigger')] });
    const sendWithoutTrigger = vi.fn(async () => ({}));
    const noTriggerManager = createManager(noTriggerFactory.factory, { sendToBot: sendWithoutTrigger });
    await noTriggerManager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig(),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });
    await noTriggerManager.pollOnce(bot.id);
    expect(sendWithoutTrigger).not.toHaveBeenCalled();

    const triggerFactory = createConnectorFactory({
      pollMessages: [
        makeSummary(1, 'Invoice due'),
        makeSummary(2, 'Weekly report'),
        makeSummary(3, 'Welcome'),
        makeSummary(4, 'Fourth'),
        makeSummary(5, 'Fifth'),
        makeSummary(6, 'Sixth'),
      ],
    });
    const sendToBot = vi.fn(async () => ({}));
    const triggerManager = createManager(triggerFactory.factory, { sendToBot });
    await triggerManager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig({ triggerPrompt: '  Summarize important new mail  ' }),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });
    expect(triggerManager.getEmailConfig({ botId: bot.id })?.triggerPrompt).toBe('Summarize important new mail');

    await triggerManager.pollOnce(bot.id);
    expect(sendToBot).toHaveBeenCalledTimes(1);
    const call = sendToBot.mock.calls[0][0] as { botId: string; content: string };
    expect(call.botId).toBe(bot.id);
    expect(call.content).toContain('Summarize important new mail');
    expect(call.content).toContain('1. From: Alice <alice@example.com> | Subject: Invoice due');
    expect(call.content).not.toContain('Sixth');
    expect(call.content).toContain('(+1 more)');

    const notes = botManager.getMessages({ botId: bot.id }).filter((message) => message.role === 'system');
    expect(notes.some((message) => message.content.startsWith('New email (6):'))).toBe(true);
  });

  it('resolves an email compose action card through emailManager and the fake connector', async () => {
    const { botManager, createManager } = createHarness();
    const bot = botManager.create({ name: 'Mailer', emoji: '📮', goal: 'Handle mail' });
    const { factory, records } = createConnectorFactory();
    const manager = createManager(factory);
    await manager.setEmailConfig({
      botId: bot.id,
      config: makeEmailConfig(),
      imapPassword: 'imap-secret',
      smtpPassword: 'smtp-secret',
    });

    const card = botManager.appendMessage({
      botId: bot.id,
      role: 'bot',
      content: 'Email draft',
      kind: 'action_card',
      meta: {
        cardType: 'email_compose',
        payload: { to: 'dest@example.com', subject: 'Draft', body_text: 'Body' },
        status: 'pending',
      },
    });

    const result = await resolveActionCard(
      { botManager, emailManager: manager },
      {
        messageId: card.id,
        action: 'send',
        edited: { subject: 'Edited', cc: 'copy@example.com' },
      }
    );

    expect(result).toEqual({ status: 'sent' });
    expect(records[0].fake.sendEmail).toHaveBeenCalledWith({
      to: 'dest@example.com',
      subject: 'Edited',
      bodyText: 'Body',
      cc: 'copy@example.com',
    });
    expect(botManager.getMessage({ id: card.id })?.meta).toMatchObject({
      status: 'sent',
      payload: { to: 'dest@example.com', subject: 'Edited', body_text: 'Body', cc: 'copy@example.com' },
    });
  });
});
