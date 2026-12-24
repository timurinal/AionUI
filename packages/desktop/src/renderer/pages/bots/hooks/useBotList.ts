/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { Bot } from '@/common/types/bot';
import { useEffect } from 'react';
import useSWR from 'swr';

export const BOTS_SWR_KEY = 'bots/list';

export const useBotList = () => {
  const { data, isLoading, mutate } = useSWR<Bot[]>(BOTS_SWR_KEY, () => ipcBridge.bots.list.invoke(), {
    revalidateOnFocus: false,
  });
  const bots = data ?? [];

  useEffect(() => {
    const unsubscribeStatus = ipcBridge.bots.statusChanged.on(({ botId, status }) => {
      void mutate((current) => current?.map((bot) => (bot.id === botId ? { ...bot, status } : bot)), {
        revalidate: false,
      });
    });
    const unsubscribeMessages = ipcBridge.bots.messagesChanged.on(({ botId }) => {
      void mutate(
        (current) => current?.map((bot) => (bot.id === botId ? { ...bot, last_message_at: Date.now() } : bot)),
        { revalidate: false }
      );
    });
    return () => {
      unsubscribeStatus();
      unsubscribeMessages();
    };
  }, [mutate]);

  return { bots, isLoading, mutate };
};
