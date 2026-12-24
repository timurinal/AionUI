/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { BotActionCardMeta, BotActionCardStatusResult, BotEmailComposePayload } from '@/common/types/bot';
import type { EmailManager } from '@process/services/email/emailManager';
import type { BotManager, BotMessageRecord } from './botManager';

export type ResolveActionCardParams = {
  messageId: string;
  action: 'send' | 'discard';
  edited?: {
    to?: string;
    subject?: string;
    body_text?: string;
    cc?: string;
  };
};

export type ActionCardServiceDeps = {
  botManager: Pick<BotManager, 'getMessage' | 'updateMessage'>;
  emailManager: Pick<EmailManager, 'sendEmail'>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseEmailComposeMeta = (message: BotMessageRecord): BotActionCardMeta | null => {
  if (message.kind !== 'action_card') return null;
  const meta = message.meta;
  if (!isRecord(meta) || meta.cardType !== 'email_compose') return null;
  const payload = meta.payload;
  if (!isRecord(payload) || typeof payload.to !== 'string') return null;
  const status = meta.status;
  if (status !== 'pending' && status !== 'sent' && status !== 'discarded') return null;
  const parsedPayload: BotEmailComposePayload = {
    to: payload.to,
    subject: typeof payload.subject === 'string' ? payload.subject : '',
    body_text: typeof payload.body_text === 'string' ? payload.body_text : '',
    ...(typeof payload.cc === 'string' && payload.cc ? { cc: payload.cc } : {}),
  };
  return {
    cardType: 'email_compose',
    payload: parsedPayload,
    status,
    ...(typeof meta.error === 'string' && meta.error ? { error: meta.error } : {}),
  };
};

/**
 * Resolve a pending email-compose action card by sending or discarding it.
 * Send failures keep the card pending and record the error in metadata.
 */
export async function resolveActionCard(
  deps: ActionCardServiceDeps,
  params: ResolveActionCardParams
): Promise<BotActionCardStatusResult> {
  const message = deps.botManager.getMessage({ id: params.messageId });
  if (!message) {
    throw new Error(`Action card not found: ${params.messageId}`);
  }
  const meta = parseEmailComposeMeta(message);
  if (!meta) {
    throw new Error(`Not an email compose action card: ${params.messageId}`);
  }
  if (meta.status !== 'pending') {
    return { status: meta.status, ...(meta.error ? { error: meta.error } : {}) };
  }

  if (params.action === 'discard') {
    const nextMeta: BotActionCardMeta = {
      cardType: 'email_compose',
      payload: meta.payload,
      status: 'discarded',
    };
    deps.botManager.updateMessage({ id: message.id, meta: { ...nextMeta } });
    return { status: 'discarded' };
  }

  const edited = params.edited ?? {};
  const to = (edited.to !== undefined ? edited.to : meta.payload.to).trim();
  if (!to) {
    throw new Error('Recipient is required');
  }
  const subject = edited.subject !== undefined ? edited.subject : meta.payload.subject;
  const bodyText = edited.body_text !== undefined ? edited.body_text : meta.payload.body_text;
  const ccRaw = (edited.cc !== undefined ? edited.cc : (meta.payload.cc ?? '')).trim();
  const payload: BotEmailComposePayload = {
    to,
    subject,
    body_text: bodyText,
    ...(ccRaw ? { cc: ccRaw } : {}),
  };

  try {
    await deps.emailManager.sendEmail(message.bot_id, {
      to,
      subject,
      bodyText,
      ...(ccRaw ? { cc: ccRaw } : {}),
    });
    const nextMeta: BotActionCardMeta = {
      cardType: 'email_compose',
      payload,
      status: 'sent',
    };
    deps.botManager.updateMessage({ id: message.id, meta: { ...nextMeta } });
    return { status: 'sent' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const nextMeta: BotActionCardMeta = {
      cardType: 'email_compose',
      payload,
      status: 'pending',
      error: detail,
    };
    deps.botManager.updateMessage({ id: message.id, meta: { ...nextMeta } });
    return { status: 'pending', error: detail };
  }
}
