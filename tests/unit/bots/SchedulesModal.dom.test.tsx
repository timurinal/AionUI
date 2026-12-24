/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Message } from '@arco-design/web-react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotSchedule } from '@/common/types/bot';
import SchedulesModal from '@/renderer/pages/bots/components/SchedulesModal';

const mocks = vi.hoisted(() => ({
  t: (key: string) => key,
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  onChanged: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t, i18n: { language: 'en-US' } }),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    bots: {
      listSchedules: { invoke: mocks.list },
      createSchedule: { invoke: mocks.create },
      updateSchedule: { invoke: mocks.update },
      deleteSchedule: { invoke: mocks.remove },
      schedulesChanged: { on: mocks.onChanged },
    },
  },
}));

const makeSchedule = (overrides: Partial<BotSchedule> = {}): BotSchedule => ({
  id: 'schedule-1',
  bot_id: 'bot-1',
  name: 'Morning brief',
  cron_expr: '0 9 * * *',
  prompt: 'Check inbox',
  enabled: true,
  next_run_at: new Date('2026-01-05T09:00:00Z').getTime(),
  created_at: 1,
  updated_at: 1,
  ...overrides,
});

describe('SchedulesModal', () => {
  beforeEach(() => {
    mocks.list.mockReset();
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.remove.mockReset();
    mocks.onChanged.mockReset();
    mocks.onChanged.mockReturnValue(mocks.unsubscribe);
    vi.spyOn(Message, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(Message, 'error').mockImplementation(() => undefined as never);
    vi.spyOn(Message, 'warning').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders loaded schedules and subscribes to schedule changes', async () => {
    mocks.list.mockResolvedValue([makeSchedule()]);
    render(<SchedulesModal visible botId='bot-1' onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('bot-schedule-name-schedule-1')).toHaveTextContent('Morning brief');
    });
    expect(screen.getByTestId('bot-schedule-human-schedule-1')).toHaveTextContent('bots.schedules.cron.daily');
    expect(screen.getByTestId('bot-schedule-enabled-schedule-1')).toBeInTheDocument();
    expect(mocks.onChanged).toHaveBeenCalledTimes(1);
    expect(mocks.list).toHaveBeenCalledWith({ botId: 'bot-1' });
  });

  it('creates a schedule inline and refreshes the list', async () => {
    mocks.list.mockResolvedValueOnce([]).mockResolvedValue([makeSchedule({ id: 'schedule-2', name: 'Nightly' })]);
    mocks.create.mockResolvedValue(makeSchedule({ id: 'schedule-2', name: 'Nightly' }));
    render(<SchedulesModal visible botId='bot-1' onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('bot-schedules-empty')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('bot-schedule-name-input'), { target: { value: 'Nightly' } });
    fireEvent.change(screen.getByTestId('bot-schedule-cron-input'), { target: { value: '0 22 * * *' } });
    fireEvent.change(screen.getByTestId('bot-schedule-prompt-input'), { target: { value: 'Summarize the day' } });
    fireEvent.click(screen.getByTestId('bot-schedule-add'));

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        botId: 'bot-1',
        name: 'Nightly',
        cronExpr: '0 22 * * *',
        prompt: 'Summarize the day',
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('bot-schedule-name-schedule-2')).toHaveTextContent('Nightly');
    });
  });

  it('toggles and deletes schedules through the bridge', async () => {
    mocks.list.mockResolvedValue([makeSchedule()]);
    mocks.update.mockResolvedValue(makeSchedule({ enabled: false }));
    mocks.remove.mockResolvedValue(undefined);
    render(<SchedulesModal visible botId='bot-1' onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('bot-schedule-schedule-1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('bot-schedule-enabled-schedule-1'));
    await waitFor(() => {
      expect(mocks.update).toHaveBeenCalledWith({ id: 'schedule-1', enabled: false });
    });

    fireEvent.click(screen.getByTestId('bot-schedule-delete-schedule-1'));
    await waitFor(() => {
      expect(mocks.remove).toHaveBeenCalledWith({ id: 'schedule-1' });
    });
  });
});
