/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import {
  MAX_PERSONAL_API_EMAIL_BODY,
  startPersonalApi,
  stopPersonalApi,
  type PersonalApiBots,
  type PersonalApiCredentials,
  type PersonalApiDeps,
  type PersonalApiEmail,
  type PersonalApiMemory,
} from '@process/services/bots/personalApi';
import { clearPendingSecureForms } from '@process/services/bots/secureFormRegistry';
import { requestCredential, submitSecureForm } from '@process/services/bots/secureFormService';
import { initSchema } from '@process/services/database/schema';
import type { EmailSummary } from '@process/services/email/emailConnector';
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

const makeSummary = (uid: number, overrides: Partial<EmailSummary> = {}): EmailSummary => ({
  uid,
  messageId: `<message-${uid}@example.com>`,
  from: 'Alice <alice@example.com>',
  to: 'Bot <bot@example.com>',
  subject: `Subject ${uid}`,
  date: '2026-01-02T03:04:05.000Z',
  snippet: `Snippet ${uid}`,
  hasAttachments: false,
  ...overrides,
});

const drivers: TestSqliteDriver[] = [];

const createDriver = (): TestSqliteDriver => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  return driver;
};

const authHeaders = (token: string): Record<string, string> => ({
  'content-type': 'application/json',
  authorization: `Bearer ${token}`,
  'x-aionui-personal-token': token,
});

const postJson = async (
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: unknown; text: string }> => {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text };
};

const startApi = async (deps: PersonalApiDeps = {}) =>
  await startPersonalApi({ token: 'personal-api-test-token', ...deps });

afterEach(async () => {
  await stopPersonalApi();
  clearPendingSecureForms();
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('personalApi', () => {
  it('requires both auth headers and rejects non-POST requests', async () => {
    const memory: PersonalApiMemory = {
      recallMemories: vi.fn(async () => []),
    };
    const handle = await startApi({ memory });
    const body = { query: 'hello', bot_id: 'bot-1' };

    expect((await postJson(handle.url, body)).status).toBe(401);
    expect((await postJson(handle.url, body, { authorization: `Bearer ${handle.token}` })).status).toBe(401);
    expect((await postJson(handle.url, body, { 'x-aionui-personal-token': handle.token })).status).toBe(401);
    expect(
      (
        await postJson(handle.url, body, {
          authorization: 'Bearer wrong',
          'x-aionui-personal-token': 'wrong',
        })
      ).status
    ).toBe(401);

    const response = await fetch(handle.url, { method: 'GET', headers: authHeaders(handle.token) });
    expect(response.status).toBe(405);
  });

  it('routes memory recall queries and validates bot_id', async () => {
    const recallMemories = vi.fn(async () => [
      {
        id: 'memory-1',
        kind: 'fact' as const,
        content: 'Likes tea',
        score: 0.87,
        updated_at: 123,
      },
    ]);
    const handle = await startApi({
      memory: { recallMemories: recallMemories as PersonalApiMemory['recallMemories'] },
    });

    const missingBot = await postJson(handle.url, { query: 'tea' }, authHeaders(handle.token));
    expect(missingBot.status).toBe(400);
    expect(missingBot.body).toEqual({ error: 'bot_id required' });

    const ok = await postJson(handle.url, { query: 'tea', limit: 3, bot_id: 'bot-1' }, authHeaders(handle.token));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual([{ id: 'memory-1', kind: 'fact', content: 'Likes tea', score: 0.87 }]);
    expect(recallMemories).toHaveBeenCalledWith('bot-1', 'tea', { topK: 3 });

    const missingQuery = await postJson(handle.url, { bot_id: 'bot-1' }, authHeaders(handle.token));
    expect(missingQuery.status).toBe(400);
  });

  it('routes email.list, email.read and email.send with truncation and validation', async () => {
    const summaries = [makeSummary(1, { snippet: 'x'.repeat(500) }), makeSummary(2), makeSummary(3)];
    const listMessages = vi.fn(async () => summaries);
    const readMessage = vi.fn(async () => ({
      uid: 9,
      messageId: '<m9@example.com>',
      from: 'sender@example.com',
      to: 'bot@example.com',
      subject: 'Long message',
      date: '2026-01-02T03:04:05.000Z',
      bodyText: 'b'.repeat(MAX_PERSONAL_API_EMAIL_BODY + 500),
      truncated: false,
    }));
    const sendEmail = vi.fn(async () => ({ messageId: '<sent@example.com>' }));
    const email: PersonalApiEmail = {
      listMessages: listMessages as PersonalApiEmail['listMessages'],
      readMessage: readMessage as PersonalApiEmail['readMessage'],
      sendEmail: sendEmail as PersonalApiEmail['sendEmail'],
    };
    const handle = await startApi({ email });
    const headers = authHeaders(handle.token);

    const list = await postJson(
      handle.url,
      { action: 'email.list', bot_id: 'bot-1', folder: 'Archive', limit: 2 },
      headers
    );
    expect(list.status).toBe(200);
    const listed = list.body as Array<Record<string, unknown>>;
    expect(listed).toHaveLength(2);
    expect(listed[0].snippet).toHaveLength(300);
    expect(listMessages).toHaveBeenCalledWith('bot-1', { folder: 'Archive', limit: 2 });

    const read = await postJson(handle.url, { action: 'email.read', bot_id: 'bot-1', uid: 9 }, headers);
    expect(read.status).toBe(200);
    const detail = read.body as Record<string, unknown>;
    expect((detail.bodyText as string).length).toBe(MAX_PERSONAL_API_EMAIL_BODY);
    expect(detail.truncated).toBe(true);
    expect(readMessage).toHaveBeenCalledWith('bot-1', 9);

    const sent = await postJson(
      handle.url,
      {
        action: 'email.send',
        bot_id: 'bot-1',
        to: 'dest@example.com',
        subject: 'Hi',
        body_text: 'Body',
        cc: 'copy@example.com',
      },
      headers
    );
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ messageId: '<sent@example.com>' });
    expect(sendEmail).toHaveBeenCalledWith('bot-1', {
      to: 'dest@example.com',
      subject: 'Hi',
      bodyText: 'Body',
      cc: 'copy@example.com',
    });

    const badUid = await postJson(handle.url, { action: 'email.read', bot_id: 'bot-1', uid: 0 }, headers);
    expect(badUid.status).toBe(400);
    const unknown = await postJson(handle.url, { action: 'email.archive', bot_id: 'bot-1' }, headers);
    expect(unknown.status).toBe(400);
  });

  it('posts a secure form, stores submitted secrets only in the vault, and reports stored afterwards', async () => {
    const driver = createDriver();
    const manager: BotManager = createBotManager(driver);
    const vault: VaultService = createVaultService(driver, createFakeCrypto());
    const onVaultChanged = vi.fn();
    const bot = manager.create({ name: 'Keeper', emoji: '🔐', goal: 'Keep secrets' });
    const credentials: PersonalApiCredentials = {
      requestCredential: (params) => requestCredential({ botManager: manager, vault }, params),
    };
    const handle = await startApi({ credentials });
    const headers = authHeaders(handle.token);

    const missingBot = await postJson(
      handle.url,
      { action: 'credential.request', alias: 'GitHub Token', reason: 'Push code' },
      headers
    );
    expect(missingBot.status).toBe(400);
    expect(missingBot.body).toEqual({ error: 'bot_id required' });

    const first = await postJson(
      handle.url,
      { action: 'credential.request', alias: 'GitHub Token', reason: 'Push code', bot_id: bot.id },
      headers
    );
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ status: 'form_posted' });

    const messagesAfterRequest = manager.getMessages({ botId: bot.id });
    expect(messagesAfterRequest).toHaveLength(1);
    expect(messagesAfterRequest[0]).toMatchObject({
      role: 'bot',
      kind: 'secure_form',
      meta: { alias: 'GitHub Token', reason: 'Push code', status: 'pending' },
    });

    const secretFields = { username: 'octocat', password: 'super-secret-token-value' };
    submitSecureForm(
      { botManager: manager, vault, onVaultChanged },
      { messageId: messagesAfterRequest[0].id, fields: secretFields, saveToVault: true }
    );

    expect(onVaultChanged).toHaveBeenCalledTimes(1);
    const vaultItems = vault.listVaultItems();
    expect(vaultItems).toHaveLength(1);
    expect(vaultItems[0]).toMatchObject({ kind: 'secret', label: 'GitHub Token' });
    expect(vaultItems[0]).not.toHaveProperty('fields');
    expect(JSON.stringify(vaultItems[0])).not.toContain(secretFields.password);
    expect(vault.revealVaultItem(vaultItems[0].id)).toEqual(secretFields);

    const storedMessage = manager.getMessages({ botId: bot.id })[0];
    expect(storedMessage.kind).toBe('secure_form');
    expect(storedMessage.meta).toEqual({
      alias: 'GitHub Token',
      reason: 'Push code',
      status: 'stored',
    });
    expect(JSON.stringify(storedMessage)).not.toContain(secretFields.password);

    const second = await postJson(
      handle.url,
      { action: 'credential.request', alias: 'GitHub Token', reason: 'Push code', bot_id: bot.id },
      headers
    );
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ status: 'stored' });
    expect(second.text).not.toContain(secretFields.password);
    expect(manager.getMessages({ botId: bot.id })).toHaveLength(1);

    const deniedRequest = await postJson(
      handle.url,
      { action: 'credential.request', alias: 'Deploy Key', reason: 'Deploy release', bot_id: bot.id },
      headers
    );
    expect(deniedRequest.body).toEqual({ status: 'form_posted' });
    const deniedMessage = manager.getMessages({ botId: bot.id })[1];
    submitSecureForm(
      { botManager: manager, vault, onVaultChanged },
      {
        messageId: deniedMessage.id,
        fields: { value: 'denied-secret-value' },
        saveToVault: false,
      }
    );
    expect(onVaultChanged).toHaveBeenCalledTimes(1);
    expect(vault.listVaultItems()).toHaveLength(1);
    const updatedDenied = manager.getMessages({ botId: bot.id })[1];
    expect(updatedDenied.meta).toEqual({
      alias: 'Deploy Key',
      reason: 'Deploy release',
      status: 'denied',
    });
    expect(JSON.stringify(updatedDenied)).not.toContain('denied-secret-value');

    const deniedAgain = await postJson(
      handle.url,
      { action: 'credential.request', alias: 'Deploy Key', reason: 'Deploy release', bot_id: bot.id },
      headers
    );
    expect(deniedAgain.body).toEqual({ status: 'form_posted' });
    expect(manager.getMessages({ botId: bot.id })).toHaveLength(3);
  });

  it('routes bot.message with case-insensitive lookup, validation and chain depth limits', async () => {
    const roster = [
      { id: 'bot-a', name: 'Alpha' },
      { id: 'bot-b', name: 'Beta' },
      { id: 'bot-c', name: 'Gamma' },
      { id: 'bot-d', name: 'Delta' },
    ];
    const appendMessage = vi.fn(() => ({ id: 'message-1' }));
    const enqueueMessage = vi.fn(async () => ({}));
    const bots: PersonalApiBots = {
      findBotById: (botId) => roster.find((item) => item.id === botId) ?? null,
      findBotByName: (name) => {
        const needle = name.trim().toLowerCase();
        return roster.find((item) => item.name.toLowerCase() === needle) ?? null;
      },
      appendMessage: appendMessage as PersonalApiBots['appendMessage'],
      enqueueMessage: enqueueMessage as PersonalApiBots['enqueueMessage'],
    };
    const handle = await startApi({ bots });
    const headers = authHeaders(handle.token);

    const missing = await postJson(handle.url, { action: 'bot.message', bot_id: 'bot-a' }, headers);
    expect(missing.status).toBe(400);

    const unknownTarget = await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-a', to_bot_name: 'Nobody', message: 'Hi' },
      headers
    );
    expect(unknownTarget.status).toBe(404);

    const self = await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-a', to_bot_name: 'alpha', message: 'Hi' },
      headers
    );
    expect(self.status).toBe(400);

    const ok = await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-a', to_bot_name: 'beta', message: 'Please review PR 12' },
      headers
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: 'sent', targetBot: 'Beta' });
    expect(appendMessage).toHaveBeenCalledWith({
      botId: 'bot-b',
      role: 'user',
      content: 'Message from Alpha: Please review PR 12',
      kind: 'text',
    });
    expect(enqueueMessage).toHaveBeenCalledWith({
      botId: 'bot-b',
      content: 'Message from Alpha: Please review PR 12',
    });

    // Build a chain Alpha -> Beta -> Gamma -> Delta, then Delta -> Alpha must be rejected.
    await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-b', to_bot_name: 'Gamma', message: 'Next' },
      headers
    );
    await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-c', to_bot_name: 'Delta', message: 'Next' },
      headers
    );
    const tooDeep = await postJson(
      handle.url,
      { action: 'bot.message', bot_id: 'bot-d', to_bot_name: 'Alpha', message: 'Loop' },
      headers
    );
    expect(tooDeep.status).toBe(400);
    expect(String((tooDeep.body as Record<string, unknown>).error)).toMatch(/chain depth/i);
  });

  it('posts email compose draft action cards without sending email', async () => {
    const bots: PersonalApiBots = {
      findBotById: (botId) => (botId === 'bot-1' ? { id: 'bot-1', name: 'Mailer' } : null),
      findBotByName: () => null,
      appendMessage: vi.fn(() => ({ id: 'message-1' })) as unknown as PersonalApiBots['appendMessage'],
      enqueueMessage: vi.fn(async () => ({})) as PersonalApiBots['enqueueMessage'],
    };
    const handle = await startApi({ bots });
    const headers = authHeaders(handle.token);

    const missingTo = await postJson(
      handle.url,
      { action: 'email.compose_draft', bot_id: 'bot-1', subject: 'Hello', body_text: 'Body' },
      headers
    );
    expect(missingTo.status).toBe(400);

    const unknownBot = await postJson(
      handle.url,
      { action: 'email.compose_draft', bot_id: 'missing', to: 'a@example.com', subject: 'Hi', body_text: 'Body' },
      headers
    );
    expect(unknownBot.status).toBe(400);

    const created = await postJson(
      handle.url,
      {
        action: 'email.compose_draft',
        bot_id: 'bot-1',
        to: 'dest@example.com',
        subject: 'Draft subject',
        body_text: 'Draft body',
        cc: 'copy@example.com',
      },
      headers
    );
    expect(created.status).toBe(200);
    expect(created.body).toEqual({ status: 'card_posted' });
    expect(bots.appendMessage).toHaveBeenCalledWith({
      botId: 'bot-1',
      role: 'bot',
      content: 'Email draft to dest@example.com: Draft subject',
      kind: 'action_card',
      meta: {
        cardType: 'email_compose',
        payload: {
          to: 'dest@example.com',
          subject: 'Draft subject',
          body_text: 'Draft body',
          cc: 'copy@example.com',
        },
        status: 'pending',
      },
    });
  });
});
