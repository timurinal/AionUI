/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { Bot, BotMessage } from '@/common/types/bot';
import MarkdownView from '@renderer/components/Markdown';
import { Button } from '@arco-design/web-react';
import classNames from 'classnames';
import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import EmailComposeCard, { parseEmailComposeMeta } from './components/EmailComposeCard';
import SecureFormCard, { type SecureFormMeta, type SecureFormStatus } from './components/SecureFormCard';

type BotMessageListProps = {
  messages: BotMessage[];
  bots?: Bot[];
  working: boolean;
  thinking: boolean;
  onRefreshMessages?: () => void | Promise<void>;
};

const WORKING_DOT_DELAYS = ['0ms', '150ms', '300ms'];
const BOT_MESSAGE_PATTERN = /^Message from ([^:\n]+): ([\s\S]*)$/;

const parseSecureFormMeta = (message: BotMessage): SecureFormMeta | null => {
  const record = message as BotMessage & { kind?: unknown; meta?: unknown };
  const kind = 'kind' in record ? record.kind : 'text';
  if (kind !== 'secure_form') return null;

  let rawMeta: unknown = record.meta;
  if (typeof rawMeta === 'string') {
    try {
      rawMeta = JSON.parse(rawMeta) as unknown;
    } catch {
      rawMeta = undefined;
    }
  }
  const meta =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? (rawMeta as Record<string, unknown>) : {};
  const rawStatus = meta.status;
  const status: SecureFormStatus = rawStatus === 'stored' || rawStatus === 'denied' ? rawStatus : 'pending';

  return {
    alias: typeof meta.alias === 'string' ? meta.alias : '',
    reason: typeof meta.reason === 'string' ? meta.reason : '',
    status,
  };
};

const BotMessageList: React.FC<BotMessageListProps> = ({ messages, bots, working, thinking, onRefreshMessages }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const endRef = useRef<HTMLDivElement>(null);
  const lastMessageId = messages[messages.length - 1]?.id;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, lastMessageId, working]);

  const indicatorText = useMemo(() => (thinking ? t('bots.page.thinking') : t('bots.page.working')), [t, thinking]);

  return (
    <div data-testid='bot-message-list' className='flex-1 min-h-0 overflow-y-auto px-20px py-16px'>
      <div className='mx-auto flex w-full max-w-800px flex-col gap-16px'>
        {messages.length === 0 && !working && (
          <div className='py-40px text-center text-13px text-t-tertiary' data-testid='bot-messages-empty'>
            {t('bots.page.emptyMessages')}
          </div>
        )}
        {messages.map((message) => {
          const secureFormMeta = parseSecureFormMeta(message);
          if (secureFormMeta) {
            return (
              <div key={message.id} data-testid={`bot-message-${message.id}`} className='flex justify-center'>
                <SecureFormCard messageId={message.id} meta={secureFormMeta} onRefresh={onRefreshMessages} />
              </div>
            );
          }

          const emailComposeMeta = parseEmailComposeMeta(message);
          if (emailComposeMeta) {
            return (
              <div key={message.id} data-testid={`bot-message-${message.id}`} className='flex justify-center'>
                <EmailComposeCard messageId={message.id} meta={emailComposeMeta} onRefresh={onRefreshMessages} />
              </div>
            );
          }

          if (message.role === 'system') {
            return (
              <div key={message.id} className='flex justify-center' data-testid={`bot-message-${message.id}`}>
                <div className='max-w-[85%] whitespace-pre-wrap rounded-8px bg-fill-2 px-12px py-6px text-center text-12px text-t-tertiary'>
                  {message.content}
                </div>
              </div>
            );
          }

          const isUser = message.role === 'user';
          const messageFrom = isUser ? BOT_MESSAGE_PATTERN.exec(message.content) : null;
          const sourceBotName = messageFrom?.[1]?.trim() ?? '';
          const sourceBot = sourceBotName
            ? bots?.find((item) => item.name.trim().toLowerCase() === sourceBotName.toLowerCase())
            : undefined;
          const displayContent = messageFrom ? messageFrom[2] : message.content;
          return (
            <div key={message.id} className='flex flex-col'>
              <div className={classNames('flex', isUser ? 'justify-end' : 'justify-start')}>
                <div
                  data-testid={`bot-message-${message.id}`}
                  data-role={message.role}
                  className={classNames(
                    'max-w-[80%] min-w-0 overflow-hidden px-14px py-8px',
                    isUser ? 'rounded-8px rounded-br-2px bg-message-user' : 'rounded-8px rounded-bl-2px bg-fill-2'
                  )}
                >
                  {messageFrom ? (
                    <div
                      data-testid={`bot-message-from-${message.id}`}
                      data-source-bot-emoji={sourceBot?.emoji ?? ''}
                      className='mb-4px flex items-center gap-4px text-11px text-t-tertiary'
                    >
                      {sourceBot ? <span className='text-12px leading-none'>{sourceBot.emoji}</span> : null}
                      <span>{t('bots.page.messageFrom', { name: sourceBotName })}</span>
                    </div>
                  ) : null}
                  <MarkdownView>{displayContent}</MarkdownView>
                </div>
              </div>
              {message.task_id && (
                <div className={classNames('mt-4px flex', isUser ? 'justify-end' : 'justify-start')}>
                  <Button
                    data-testid={`bot-task-link-${message.id}`}
                    size='mini'
                    type='secondary'
                    className='!h-22px !rounded-full !px-8px !text-11px !text-t-secondary'
                    onClick={() => {
                      void navigate(`/conversation/${message.task_id}`);
                    }}
                  >
                    {t('bots.page.viewTask')}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        {working && (
          <div data-testid='bot-working-indicator' className='flex items-center gap-8px text-12px text-t-tertiary'>
            <span className='flex items-center gap-3px'>
              {WORKING_DOT_DELAYS.map((delay) => (
                <span
                  key={delay}
                  className='size-5px rounded-full bg-t-tertiary animate-bounce'
                  style={{ animationDelay: delay }}
                />
              ))}
            </span>
            <span>{indicatorText}</span>
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
};

export default BotMessageList;
