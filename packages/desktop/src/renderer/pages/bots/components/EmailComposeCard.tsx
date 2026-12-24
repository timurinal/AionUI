/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { BotActionCardStatus, BotEmailComposePayload, BotMessage } from '@/common/types/bot';
import { Button, Input, Message } from '@arco-design/web-react';
import { CheckOne, CloseOne, Mail } from '@icon-park/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type EmailComposeMeta = {
  payload: BotEmailComposePayload;
  status: BotActionCardStatus;
  error?: string;
};

type EmailComposeCardProps = {
  messageId: string;
  meta: EmailComposeMeta;
  onRefresh?: () => void | Promise<void>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Extract email-compose action card metadata from a stored bot message.
 */
export function parseEmailComposeMeta(message: BotMessage): EmailComposeMeta | null {
  const record = message as BotMessage & { kind?: unknown; meta?: unknown };
  if (record.kind !== 'action_card') return null;

  let rawMeta: unknown = record.meta;
  if (typeof rawMeta === 'string') {
    try {
      rawMeta = JSON.parse(rawMeta) as unknown;
    } catch {
      rawMeta = undefined;
    }
  }
  if (!isRecord(rawMeta) || rawMeta.cardType !== 'email_compose' || !isRecord(rawMeta.payload)) return null;
  const payload = rawMeta.payload;
  if (typeof payload.to !== 'string') return null;
  const status: BotActionCardStatus =
    rawMeta.status === 'sent' || rawMeta.status === 'discarded' ? rawMeta.status : 'pending';
  return {
    payload: {
      to: payload.to,
      subject: typeof payload.subject === 'string' ? payload.subject : '',
      body_text: typeof payload.body_text === 'string' ? payload.body_text : '',
      ...(typeof payload.cc === 'string' && payload.cc ? { cc: payload.cc } : {}),
    },
    status,
    ...(typeof rawMeta.error === 'string' && rawMeta.error ? { error: rawMeta.error } : {}),
  };
}

const EmailComposeCard: React.FC<EmailComposeCardProps> = ({ messageId, meta, onRefresh }) => {
  const { t } = useTranslation();
  const [to, setTo] = useState(meta.payload.to);
  const [cc, setCc] = useState(meta.payload.cc ?? '');
  const [subject, setSubject] = useState(meta.payload.subject);
  const [bodyText, setBodyText] = useState(meta.payload.body_text);
  const [localStatus, setLocalStatus] = useState<BotActionCardStatus | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<'send' | 'discard' | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    setTo(meta.payload.to);
    setCc(meta.payload.cc ?? '');
    setSubject(meta.payload.subject);
    setBodyText(meta.payload.body_text);
    setLocalStatus(null);
    setLocalError(null);
    setSubmitting(null);
    submittingRef.current = false;
    // Reset only when the message identity changes, not on every meta refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId]);

  const status: BotActionCardStatus = meta.status === 'pending' ? (localStatus ?? 'pending') : meta.status;
  const error = localError ?? meta.error;

  const refreshMessages = useCallback(async () => {
    try {
      await onRefresh?.();
    } catch (refreshError) {
      console.error('Failed to refresh bot messages after action card resolve:', refreshError);
    }
  }, [onRefresh]);

  const handleSend = useCallback(async () => {
    if (status !== 'pending' || submittingRef.current) return;
    const recipient = to.trim();
    if (!recipient) {
      Message.warning(t('bots.emailCompose.recipientRequired'));
      return;
    }
    submittingRef.current = true;
    setSubmitting('send');
    setLocalError(null);
    try {
      const result = await ipcBridge.bots.resolveActionCard.invoke({
        messageId,
        action: 'send',
        edited: {
          to: recipient,
          subject,
          body_text: bodyText,
          cc: cc.trim(),
        },
      });
      if (result.status === 'sent') {
        setLocalStatus('sent');
        Message.success(t('bots.emailCompose.sentSuccess'));
      } else if (result.status === 'discarded') {
        setLocalStatus('discarded');
      } else {
        setLocalStatus('pending');
        const detail = result.error ?? t('bots.emailCompose.sendFailed');
        setLocalError(detail);
        Message.error(detail);
      }
      await refreshMessages();
    } catch (sendError) {
      console.error('Failed to send email from action card:', sendError);
      Message.error(t('bots.emailCompose.sendFailed'));
    } finally {
      submittingRef.current = false;
      setSubmitting(null);
    }
  }, [bodyText, cc, messageId, refreshMessages, status, subject, t, to]);

  const handleDiscard = useCallback(async () => {
    if (status !== 'pending' || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting('discard');
    try {
      const result = await ipcBridge.bots.resolveActionCard.invoke({ messageId, action: 'discard' });
      setLocalStatus(result.status === 'sent' ? 'sent' : result.status === 'pending' ? 'pending' : 'discarded');
      await refreshMessages();
    } catch (discardError) {
      console.error('Failed to discard email action card:', discardError);
      Message.error(t('bots.emailCompose.discardFailed'));
    } finally {
      submittingRef.current = false;
      setSubmitting(null);
    }
  }, [messageId, refreshMessages, status, t]);

  const summarySubject = meta.payload.subject.trim() || t('bots.emailCompose.noSubject');

  if (status === 'sent') {
    return (
      <div
        data-testid={`bot-email-compose-${messageId}`}
        data-status='sent'
        className='flex w-full max-w-560px items-center gap-8px rounded-10px border border-solid border-line bg-1 px-12px py-8px text-13px text-success'
      >
        <CheckOne theme='outline' size='16' />
        <span className='shrink-0 font-500'>{t('bots.emailCompose.sentTitle')}</span>
        <span className='min-w-0 truncate text-12px text-t-tertiary'>
          · {t('bots.emailCompose.summary', { to: meta.payload.to, subject: summarySubject })}
        </span>
      </div>
    );
  }

  if (status === 'discarded') {
    return (
      <div
        data-testid={`bot-email-compose-${messageId}`}
        data-status='discarded'
        className='flex w-full max-w-560px flex-col gap-2px rounded-10px border border-solid border-line bg-fill-1 px-12px py-8px text-12px text-t-tertiary'
      >
        <div className='flex items-center gap-6px'>
          <CloseOne theme='outline' size='14' />
          <span className='font-500'>{t('bots.emailCompose.discardedTitle')}</span>
        </div>
        <div className='truncate'>
          {t('bots.emailCompose.summary', { to: meta.payload.to, subject: summarySubject })}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`bot-email-compose-${messageId}`}
      data-status='pending'
      className='w-full max-w-560px rounded-12px border border-solid border-line bg-1 p-14px'
    >
      <div className='flex items-start gap-10px'>
        <span className='flex size-32px shrink-0 items-center justify-center rounded-full bg-primary-light-1 text-primary'>
          <Mail theme='outline' size='16' />
        </span>
        <div className='min-w-0 flex-1'>
          <div className='text-14px font-600 text-t-primary'>{t('bots.emailCompose.title')}</div>
          <p className='mb-0 mt-4px text-13px text-t-secondary leading-relaxed'>{t('bots.emailCompose.description')}</p>
        </div>
      </div>

      <div className='mt-12px flex flex-col gap-8px'>
        <div className='flex flex-col gap-4px'>
          <span className='text-12px text-t-secondary'>{t('bots.emailCompose.toLabel')}</span>
          <Input
            data-testid={`bot-email-compose-to-${messageId}`}
            value={to}
            onChange={setTo}
            disabled={submitting !== null}
            autoComplete='off'
          />
        </div>
        <div className='flex flex-col gap-4px'>
          <span className='text-12px text-t-secondary'>{t('bots.emailCompose.ccLabel')}</span>
          <Input
            data-testid={`bot-email-compose-cc-${messageId}`}
            value={cc}
            onChange={setCc}
            disabled={submitting !== null}
            autoComplete='off'
          />
        </div>
        <div className='flex flex-col gap-4px'>
          <span className='text-12px text-t-secondary'>{t('bots.emailCompose.subjectLabel')}</span>
          <Input
            data-testid={`bot-email-compose-subject-${messageId}`}
            value={subject}
            onChange={setSubject}
            disabled={submitting !== null}
            autoComplete='off'
          />
        </div>
        <div className='flex flex-col gap-4px'>
          <span className='text-12px text-t-secondary'>{t('bots.emailCompose.bodyLabel')}</span>
          <Input.TextArea
            data-testid={`bot-email-compose-body-${messageId}`}
            value={bodyText}
            onChange={setBodyText}
            disabled={submitting !== null}
            autoSize={{ minRows: 4, maxRows: 10 }}
          />
        </div>

        {error ? (
          <div
            data-testid={`bot-email-compose-error-${messageId}`}
            className='break-words rounded-6px bg-danger-light-1 px-8px py-6px text-12px text-danger'
          >
            {error}
          </div>
        ) : null}

        <div className='flex justify-end gap-8px'>
          <Button
            data-testid={`bot-email-compose-discard-${messageId}`}
            type='secondary'
            size='small'
            status='danger'
            loading={submitting === 'discard'}
            disabled={submitting !== null}
            onClick={() => void handleDiscard()}
          >
            {t('bots.emailCompose.discard')}
          </Button>
          <Button
            data-testid={`bot-email-compose-send-${messageId}`}
            type='primary'
            size='small'
            loading={submitting === 'send'}
            disabled={submitting !== null || !to.trim()}
            onClick={() => void handleSend()}
          >
            {t('bots.emailCompose.send')}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default EmailComposeCard;
