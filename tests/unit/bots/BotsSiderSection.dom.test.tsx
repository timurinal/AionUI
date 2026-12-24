/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from '@/common/types/bot';
import BotsSiderSection from '@/renderer/components/layout/Sider/BotsSiderSection';

const fixtures = vi.hoisted(() => {
  const bots: Bot[] = [
    {
      id: 'bot-alpha',
      name: 'Alpha',
      emoji: '🤖',
      label: 'Researcher',
      goal: 'Research things',
      status: 'idle',
      pinned: true,
      hidden: false,
      last_message_at: 100,
      created_at: 1,
      updated_at: 1,
    },
    {
      id: 'bot-beta',
      name: 'Beta',
      emoji: '🛠️',
      goal: 'Build things',
      status: 'working',
      pinned: false,
      hidden: false,
      last_message_at: 200,
      created_at: 1,
      updated_at: 1,
    },
    {
      id: 'bot-gamma',
      name: 'Gamma',
      emoji: '🐙',
      goal: 'Watch things',
      status: 'blocked',
      pinned: false,
      hidden: false,
      last_message_at: 300,
      created_at: 1,
      updated_at: 1,
    },
  ];
  return {
    bots,
    refreshBots: vi.fn(),
    navigate: vi.fn(),
  };
});

vi.mock('@renderer/pages/bots/hooks/useBotList', () => ({
  useBotList: () => ({
    bots: fixtures.bots,
    isLoading: false,
    mutate: fixtures.refreshBots,
  }),
}));

vi.mock('@renderer/pages/bots/BotEditModal', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  return {
    default: ({ visible }: { visible: boolean }) =>
      visible ? ReactModule.createElement('div', { 'data-testid': 'bot-edit-modal-open' }) : null,
  };
});

vi.mock('@renderer/utils/ui/siderTooltip', () => ({ cleanupSiderTooltips: vi.fn() }));
vi.mock('@renderer/utils/ui/focus', () => ({ blurActiveElement: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => fixtures.navigate }));
vi.mock('@/common', () => ({
  ipcBridge: {
    bots: {
      update: { invoke: vi.fn() },
      delete: { invoke: vi.fn() },
    },
  },
}));

vi.mock('@arco-design/web-react', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  const Modal = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);
  Modal.confirm = vi.fn();
  const Menu = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);
  Menu.Item = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);

  return {
    Dropdown: ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children),
    Menu,
    Message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
    Modal,
    Tooltip: ({ children }: { children?: React.ReactNode }) =>
      ReactModule.createElement(ReactModule.Fragment, null, children),
  };
});

vi.mock('@icon-park/react', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  const icon = (name: string) =>
    function MockIcon(props: Record<string, unknown>) {
      return ReactModule.createElement('span', { ...props, 'data-mock-icon': name });
    };

  return {
    DeleteOne: icon('DeleteOne'),
    EditOne: icon('EditOne'),
    MoreOne: icon('MoreOne'),
    Plus: icon('Plus'),
    Pushpin: icon('Pushpin'),
    Right: icon('Right'),
  };
});

const renderSection = () => render(<BotsSiderSection collapsed={false} pathname='/guid' siderTooltipProps={{}} />);

describe('BotsSiderSection', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders pinned-first roster with emoji, label and status presence dot', () => {
    const { container } = renderSection();

    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="bot-sider-item-"]'));
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'bot-sider-item-bot-alpha',
      'bot-sider-item-bot-gamma',
      'bot-sider-item-bot-beta',
    ]);

    const alphaRow = screen.getByTestId('bot-sider-item-bot-alpha');
    expect(within(alphaRow).getByText('Alpha')).toBeInTheDocument();
    expect(within(alphaRow).getByText('Researcher')).toBeInTheDocument();
    expect(within(alphaRow).getByText('🤖')).toBeInTheDocument();

    expect(screen.getByTestId('bot-presence-bot-alpha').className).toContain('bg-t-tertiary');
    expect(screen.getByTestId('bot-presence-bot-beta').className).toContain('animate-pulse');
    expect(screen.getByTestId('bot-presence-bot-gamma').className).toContain('bg-danger');
  });

  it('opens the create bot modal from the section header', () => {
    renderSection();

    expect(screen.queryByTestId('bot-edit-modal-open')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bots-create-btn'));
    expect(screen.getByTestId('bot-edit-modal-open')).toBeInTheDocument();
  });
});
