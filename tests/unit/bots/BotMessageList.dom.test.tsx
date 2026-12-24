/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bot, BotMessage } from '@/common/types/bot';
import BotMessageList from '@/renderer/pages/bots/BotMessageList';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => `${key}:${params?.name ?? ''}` }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@renderer/components/Markdown', () => ({
  default: ({ children }: { children: React.ReactNode }) => <span data-testid='markdown'>{children}</span>,
}));

const makeBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: 'bot-alpha',
  name: 'Alpha',
  emoji: '🤖',
  goal: 'Help',
  status: 'idle',
  pinned: false,
  hidden: false,
  created_at: 1,
  updated_at: 1,
  ...overrides,
});

const makeMessage = (overrides: Partial<BotMessage> = {}): BotMessage => ({
  id: 'msg-1',
  bot_id: 'bot-beta',
  role: 'user',
  content: 'Message from Alpha: Please review PR 12',
  created_at: 1,
  ...overrides,
});

describe('BotMessageList', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders bot-to-bot messages with a source chip and strips the prefix from the body', () => {
    render(<BotMessageList messages={[makeMessage()]} bots={[makeBot()]} working={false} thinking={false} />);

    const chip = screen.getByTestId('bot-message-from-msg-1');
    expect(chip).toHaveTextContent('bots.page.messageFrom:Alpha');
    expect(chip).toHaveAttribute('data-source-bot-emoji', '🤖');
    expect(screen.getByTestId('markdown')).toHaveTextContent('Please review PR 12');
    expect(screen.getByTestId('markdown')).not.toHaveTextContent('Message from Alpha:');
  });

  it('renders a styled prefix without an emoji when the source bot cannot be resolved', () => {
    render(
      <BotMessageList
        messages={[makeMessage({ content: 'Message from Unknown: Hello there' })]}
        bots={[makeBot()]}
        working={false}
        thinking={false}
      />
    );

    const chip = screen.getByTestId('bot-message-from-msg-1');
    expect(chip).toHaveTextContent('bots.page.messageFrom:Unknown');
    expect(chip).toHaveAttribute('data-source-bot-emoji', '');
    expect(screen.getByTestId('markdown')).toHaveTextContent('Hello there');
  });
});
