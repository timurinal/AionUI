/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export type BotStatus = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done';

export type Bot = {
  id: string;
  name: string;
  emoji: string;
  label?: string;
  goal: string;
  model_id?: string;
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
