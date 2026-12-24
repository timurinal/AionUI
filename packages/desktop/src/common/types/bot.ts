/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

export type BotStatus = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done';

export type Bot = {
  id: string;
  name: string;
  emoji: string;
  label?: string;
  goal: string;
  model_id?: string;
  workspace?: string;
  status: BotStatus;
  pinned: boolean;
  hidden: boolean;
  last_message_at?: number;
  created_at: number;
  updated_at: number;
};

export type BotRole = 'user' | 'bot' | 'system';

export type BotMessage = {
  id: string;
  bot_id: string;
  role: BotRole;
  content: string;
  task_id?: string;
  created_at: number;
};

export type BotTask = {
  id: string;
  bot_id: string;
  title: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  created_at: number;
};

export type BotSchedule = {
  id: string;
  bot_id: string;
  name: string;
  cron_expr: string;
  prompt: string;
  enabled: boolean;
  last_run_at?: number;
  next_run_at?: number;
  created_at: number;
  updated_at: number;
};

export type BotActionCardStatus = 'pending' | 'sent' | 'discarded';

export type BotEmailComposePayload = {
  to: string;
  subject: string;
  body_text: string;
  cc?: string;
};

export type BotActionCardMeta = {
  cardType: 'email_compose';
  payload: BotEmailComposePayload;
  status: BotActionCardStatus;
  error?: string;
};

export type BotActionCardStatusResult = {
  status: BotActionCardStatus;
  error?: string;
};
