/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotActionCardMeta } from '@/common/types/bot';
import { resolveActionCard } from '@process/services/bots/actionCardService';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import { initSchema } from '@process/services/database/schema';
import type { EmailManager } from '@process/services/email/emailManager';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const drivers: TestSqliteDriver[] = [];

const createHarness = () => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  const botManager: BotManager = createBotManager(driver);
  const bot = botManager.create({ name: 'Mailer', emoji: '📮', goal: 'Handle mail' });
  const sendEmail = vi.fn(async () => ({ messageId: '<sent@example.com>' }));
  const emailManager = { sendEmail } as unknown as Pick<EmailManager, 'sendEmail'>;
  const appendCard = (meta: BotActionCardMeta) =>
    botManager.appendMessage({
      botId: bot.id,
      role: 'bot',
      content: 'Email draft',
      kind: 'action_card',
      meta: { ...meta },
    });
  return { botManager, emailManager, sendEmail, bot, appendCard };
};

afterEach(() => {
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('actionCardService', () => {
  it('sends a pending card with edited fields and marks it sent', async () => {
    const { botManager, emailManager, sendEmail, bot, appendCard } = createHarness();
    const card = appendCard({
      cardType: 'email_compose',
      payload: { to: 'old@example.com', subject: 'Draft subject', body_text: 'Draft body' },
      status: 'pending',
    });

    const result = await resolveActionCard(
      { botManager, emailManager },
      {
        messageId: card.id,
        action: 'send',
        edited: { to: 'new@example.com', cc: 'copy@example.com', body_text: 'Edited body' },
      }
    );

    expect(result).toEqual({ status: 'sent' });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(bot.id, {
      to: 'new@example.com',
      subject: 'Draft subject',
      bodyText: 'Edited body',
      cc: 'copy@example.com',
    });
    expect(botManager.getMessage({ id: card.id })?.meta).toEqual({
      cardType: 'email_compose',
      payload: {
        to: 'new@example.com',
        subject: 'Draft subject',
        body_text: 'Edited body',
        cc: 'copy@example.com',
      },
      status: 'sent',
    });

    const again = await resolveActionCard({ botManager, emailManager }, { messageId: card.id, action: 'send' });
    expect(again).toEqual({ status: 'sent' });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps cards pending with an error when sending fails, and discards cards without sending', async () => {
    const { botManager, emailManager, sendEmail, appendCard } = createHarness();
    const failingCard = appendCard({
      cardType: 'email_compose',
      payload: { to: 'dest@example.com', subject: 'Hi', body_text: 'Body' },
      status: 'pending',
    });
    sendEmail.mockRejectedValueOnce(new Error('SMTP rejected recipient'));

    const failed = await resolveActionCard({ botManager, emailManager }, { messageId: failingCard.id, action: 'send' });
    expect(failed).toEqual({ status: 'pending', error: 'SMTP rejected recipient' });
    expect(botManager.getMessage({ id: failingCard.id })?.meta).toMatchObject({
      status: 'pending',
      error: 'SMTP rejected recipient',
    });

    const discardCard = appendCard({
      cardType: 'email_compose',
      payload: { to: 'dest@example.com', subject: 'Hi', body_text: 'Body' },
      status: 'pending',
    });
    const discarded = await resolveActionCard(
      { botManager, emailManager },
      { messageId: discardCard.id, action: 'discard' }
    );
    expect(discarded).toEqual({ status: 'discarded' });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(botManager.getMessage({ id: discardCard.id })?.meta).toMatchObject({ status: 'discarded' });

    await expect(
      resolveActionCard({ botManager, emailManager }, { messageId: 'missing', action: 'send' })
    ).rejects.toThrow(/not found/i);
  });

  it('rejects messages that are not email compose action cards', async () => {
    const { botManager, emailManager, bot } = createHarness();
    const plain = botManager.appendMessage({ botId: bot.id, role: 'bot', content: 'Hello' });
    await expect(
      resolveActionCard({ botManager, emailManager }, { messageId: plain.id, action: 'send' })
    ).rejects.toThrow(/action card/i);
  });
});
