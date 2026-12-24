/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { Bot, BotStatus } from '@/common/types/bot';

export const BOT_EMOJI_PRESETS = [
  '🤖',
  '🧠',
  '📚',
  '🔬',
  '🧪',
  '💡',
  '📝',
  '📊',
  '📈',
  '🛠️',
  '🎨',
  '🎬',
  '🎵',
  '📣',
  '🔍',
  '🧭',
  '💼',
  '🧮',
  '🌐',
  '⚡',
  '🚀',
  '🪄',
  '🦉',
  '🐙',
] as const;

export type BotStatusMeta = {
  dotClass: string;
  chipClass: string;
};

export const BOT_STATUS_META: Record<BotStatus, BotStatusMeta> = {
  idle: { dotClass: 'bg-t-tertiary', chipClass: 'bg-fill-2 text-t-secondary' },
  thinking: { dotClass: 'bg-primary animate-pulse', chipClass: 'bg-primary-light-1 text-primary' },
  working: { dotClass: 'bg-primary animate-pulse', chipClass: 'bg-primary-light-1 text-primary' },
  waiting: { dotClass: 'bg-warning', chipClass: 'bg-warning-light-1 text-warning' },
  blocked: { dotClass: 'bg-danger', chipClass: 'bg-danger-light-1 text-danger' },
  done: { dotClass: 'bg-success', chipClass: 'bg-success-light-1 text-success' },
};

export const BOT_STATUS_LABEL_KEYS: Record<BotStatus, string> = {
  idle: 'bots.status.idle',
  thinking: 'bots.status.thinking',
  working: 'bots.status.working',
  waiting: 'bots.status.waiting',
  blocked: 'bots.status.blocked',
  done: 'bots.status.done',
};

export const getBotStatusMeta = (status: BotStatus): BotStatusMeta => BOT_STATUS_META[status] ?? BOT_STATUS_META.idle;

export const isBotWorking = (status: BotStatus): boolean => status === 'thinking' || status === 'working';

export const sortBotsForSider = (bots: Bot[]): Bot[] => {
  return [...bots].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aTime = a.last_message_at ?? a.created_at;
    const bTime = b.last_message_at ?? b.created_at;
    return bTime - aTime;
  });
};
