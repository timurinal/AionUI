/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider, Message } from '@arco-design/web-react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmailComposeCard, {
  parseEmailComposeMeta,
  type EmailComposeMeta,
} from '@/renderer/pages/bots/components/EmailComposeCard';

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    bots: {
      resolveActionCard: {
        invoke: mocks.resolve,
      },
    },
  },
}));

const pendingMeta = (overrides: Partial<EmailComposeMeta> = {}): EmailComposeMeta => ({
  payload: {
    to: 'dest@example.com',
    subject: 'Draft subject',
    body_text: 'Draft body',
  },
  status: 'pending',
  ...overrides,
});

const renderCard = (meta: EmailComposeMeta, onRefresh?: () => void | Promise<void>) =>
  render(
    <ConfigProvider>
      <EmailComposeCard messageId='msg-1' meta={meta} onRefresh={onRefresh} />
    </ConfigProvider>
  );

describe('EmailComposeCard', () => {
  beforeEach(() => {
    mocks.resolve.mockReset();
    vi.spyOn(Message, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(Message, 'error').mockImplementation(() => undefined as never);
    vi.spyOn(Message, 'warning').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('parses email compose action card metadata', () => {
    const parsed = parseEmailComposeMeta({
      id: 'msg-1',
      bot_id: 'bot-1',
      role: 'bot',
      content: 'Email draft',
      created_at: 1,
      ...({
        kind: 'action_card',
        meta: {
          cardType: 'email_compose',
          payload: { to: 'a@example.com', subject: 'Hi', body_text: 'Body', cc: 'b@example.com' },
          status: 'pending',
        },
      } as Record<string, unknown>),
    });
    expect(parsed).toEqual({
      payload: { to: 'a@example.com', subject: 'Hi', body_text: 'Body', cc: 'b@example.com' },
      status: 'pending',
    });
    expect(
      parseEmailComposeMeta({
        id: 'msg-2',
        bot_id: 'bot-1',
        role: 'bot',
        content: 'Hello',
        created_at: 1,
      })
    ).toBeNull();
  });

  it('renders editable pending fields and sends edited values', async () => {
    mocks.resolve.mockResolvedValue({ status: 'sent' });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderCard(pendingMeta(), onRefresh);

    expect(screen.getByTestId('bot-email-compose-msg-1')).toHaveAttribute('data-status', 'pending');
    expect(screen.getByTestId('bot-email-compose-to-msg-1')).toHaveValue('dest@example.com');
    expect(screen.getByTestId('bot-email-compose-subject-msg-1')).toHaveValue('Draft subject');

    fireEvent.change(screen.getByTestId('bot-email-compose-to-msg-1'), {
      target: { value: 'new@example.com' },
    });
    fireEvent.change(screen.getByTestId('bot-email-compose-cc-msg-1'), {
      target: { value: 'copy@example.com' },
    });
    fireEvent.change(screen.getByTestId('bot-email-compose-subject-msg-1'), {
      target: { value: 'Updated subject' },
    });
    fireEvent.change(screen.getByTestId('bot-email-compose-body-msg-1'), {
      target: { value: 'Updated body' },
    });
    fireEvent.click(screen.getByTestId('bot-email-compose-send-msg-1'));

    await waitFor(() => {
      expect(mocks.resolve).toHaveBeenCalledWith({
        messageId: 'msg-1',
        action: 'send',
        edited: {
          to: 'new@example.com',
          subject: 'Updated subject',
          body_text: 'Updated body',
          cc: 'copy@example.com',
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('bot-email-compose-msg-1')).toHaveAttribute('data-status', 'sent');
    });
    expect(screen.queryByTestId('bot-email-compose-send-msg-1')).not.toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the card pending with the error when sending fails', async () => {
    mocks.resolve.mockResolvedValue({ status: 'pending', error: 'SMTP rejected recipient' });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderCard(pendingMeta(), onRefresh);

    fireEvent.click(screen.getByTestId('bot-email-compose-send-msg-1'));

    await waitFor(() => {
      expect(screen.getByTestId('bot-email-compose-error-msg-1')).toHaveTextContent('SMTP rejected recipient');
    });
    expect(screen.getByTestId('bot-email-compose-msg-1')).toHaveAttribute('data-status', 'pending');
    expect(screen.getByTestId('bot-email-compose-send-msg-1')).toBeInTheDocument();
  });

  it('discards pending drafts and renders collapsed sent/discarded states', async () => {
    mocks.resolve.mockResolvedValue({ status: 'discarded' });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderCard(pendingMeta(), onRefresh);

    fireEvent.click(screen.getByTestId('bot-email-compose-discard-msg-1'));
    await waitFor(() => {
      expect(mocks.resolve).toHaveBeenCalledWith({ messageId: 'msg-1', action: 'discard' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('bot-email-compose-msg-1')).toHaveAttribute('data-status', 'discarded');
    });
    expect(screen.queryByTestId('bot-email-compose-send-msg-1')).not.toBeInTheDocument();

    rerender(
      <ConfigProvider>
        <EmailComposeCard messageId='msg-2' meta={pendingMeta({ status: 'sent' })} />
      </ConfigProvider>
    );
    expect(screen.getByTestId('bot-email-compose-msg-2')).toHaveAttribute('data-status', 'sent');
    expect(screen.queryByTestId('bot-email-compose-body-msg-2')).not.toBeInTheDocument();
  });
});
