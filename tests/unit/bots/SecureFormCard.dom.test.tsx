/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider, Message } from '@arco-design/web-react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SecureFormCard, { type SecureFormMeta } from '@/renderer/pages/bots/components/SecureFormCard';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    bots: {
      submitSecureForm: {
        invoke: mocks.submit,
      },
    },
  },
}));

const pendingMeta = (overrides: Partial<SecureFormMeta> = {}): SecureFormMeta => ({
  alias: 'Work email',
  reason: 'Needed to sign in to the mail account',
  status: 'pending',
  ...overrides,
});

const renderCard = (meta: SecureFormMeta, onRefresh?: () => void | Promise<void>) =>
  render(
    <ConfigProvider>
      <SecureFormCard messageId='msg-1' meta={meta} onRefresh={onRefresh} />
    </ConfigProvider>
  );

describe('SecureFormCard', () => {
  beforeEach(() => {
    mocks.submit.mockReset();
    vi.spyOn(Message, 'warning').mockImplementation(() => undefined as never);
    vi.spyOn(Message, 'error').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders pending credentials form with alias and reason', () => {
    renderCard(pendingMeta());

    expect(screen.getByTestId('bot-secure-form-msg-1')).toHaveAttribute('data-status', 'pending');
    expect(screen.getByTestId('bot-secure-form-alias-msg-1')).toHaveTextContent('Work email');
    expect(screen.getByText('Needed to sign in to the mail account')).toBeInTheDocument();
    expect(screen.getByTestId('bot-secure-form-username-msg-1')).toBeInTheDocument();
    expect(screen.getByTestId('bot-secure-form-password-msg-1')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-secure-form-secret-msg-1')).not.toBeInTheDocument();
  });

  it('submits credential fields, clears values and asks for a refresh', async () => {
    mocks.submit.mockResolvedValue(undefined);
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderCard(pendingMeta(), onRefresh);

    fireEvent.change(screen.getByTestId('bot-secure-form-username-msg-1'), {
      target: { value: 'user@example.com' },
    });
    fireEvent.change(screen.getByTestId('bot-secure-form-password-msg-1'), {
      target: { value: 's3cret!' },
    });
    fireEvent.click(screen.getByTestId('bot-secure-form-submit-msg-1'));

    await waitFor(() => {
      expect(mocks.submit).toHaveBeenCalledWith({
        messageId: 'msg-1',
        fields: { username: 'user@example.com', password: 's3cret!' },
        saveToVault: true,
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const card = screen.getByTestId('bot-secure-form-msg-1');
    expect(card).toHaveAttribute('data-status', 'stored');
    expect(card).toHaveTextContent('bots.secureForm.stored');
    expect(screen.queryByTestId('bot-secure-form-username-msg-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bot-secure-form-password-msg-1')).not.toBeInTheDocument();
  });

  it('uses a single secret field for non-credential aliases and honors saveToVault=false', async () => {
    mocks.submit.mockResolvedValue(undefined);
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderCard(pendingMeta({ alias: 'Deploy key', reason: 'Push releases' }), onRefresh);

    expect(screen.queryByTestId('bot-secure-form-username-msg-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('bot-secure-form-secret-msg-1')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('bot-secure-form-secret-msg-1'), {
      target: { value: 'ssh-private-key' },
    });
    fireEvent.click(screen.getByTestId('bot-secure-form-save-msg-1'));
    fireEvent.click(screen.getByTestId('bot-secure-form-submit-msg-1'));

    await waitFor(() => {
      expect(mocks.submit).toHaveBeenCalledWith({
        messageId: 'msg-1',
        fields: { value: 'ssh-private-key' },
        saveToVault: false,
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('shows an error and keeps the form pending when submission fails', async () => {
    mocks.submit.mockRejectedValue(new Error('backend unavailable'));
    const onRefresh = vi.fn();
    renderCard(pendingMeta(), onRefresh);

    fireEvent.change(screen.getByTestId('bot-secure-form-username-msg-1'), {
      target: { value: 'user@example.com' },
    });
    fireEvent.change(screen.getByTestId('bot-secure-form-password-msg-1'), {
      target: { value: 's3cret!' },
    });
    fireEvent.click(screen.getByTestId('bot-secure-form-submit-msg-1'));

    await waitFor(() => {
      expect(Message.error).toHaveBeenCalledWith('bots.secureForm.submitFailed');
    });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.getByTestId('bot-secure-form-msg-1')).toHaveAttribute('data-status', 'pending');
    expect(screen.getByTestId('bot-secure-form-username-msg-1')).toBeInTheDocument();
  });

  it('renders stored and denied states without exposing form inputs', () => {
    const { rerender } = renderCard(pendingMeta({ status: 'stored' }));
    expect(screen.getByTestId('bot-secure-form-msg-1')).toHaveAttribute('data-status', 'stored');
    expect(screen.queryByTestId('bot-secure-form-submit-msg-1')).not.toBeInTheDocument();

    rerender(
      <ConfigProvider>
        <SecureFormCard messageId='msg-1' meta={pendingMeta({ status: 'denied' })} />
      </ConfigProvider>
    );
    expect(screen.getByTestId('bot-secure-form-msg-1')).toHaveAttribute('data-status', 'denied');
    expect(screen.getByText('bots.secureForm.deniedNote')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-secure-form-submit-msg-1')).not.toBeInTheDocument();
  });
});
