/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { getBotManager } from './botManager';
import { createBotOrchestrator, type BotOrchestrator } from './botOrchestrator';

let orchestratorPromise: Promise<BotOrchestrator> | null = null;

function getBotOrchestrator(): Promise<BotOrchestrator> {
  if (!orchestratorPromise) {
    orchestratorPromise = getBotManager()
      .then((manager) => createBotOrchestrator(manager))
      .catch((error: unknown) => {
        orchestratorPromise = null;
        throw error;
      });
  }
  return orchestratorPromise;
}

/**
 * Register main-process handlers for the app-side bots bridge.
 */
export function initBotsBridge(): void {
  ipcBridge.bots.list.provider(async () => {
    const manager = await getBotManager();
    return manager.list();
  });

  ipcBridge.bots.create.provider(async (params) => {
    const manager = await getBotManager();
    return manager.create(params);
  });

  ipcBridge.bots.update.provider(async (params) => {
    const manager = await getBotManager();
    return manager.update(params);
  });

  ipcBridge.bots.delete.provider(async ({ id }) => {
    const manager = await getBotManager();
    manager.delete({ id });
  });

  ipcBridge.bots.getMessages.provider(async (params) => {
    const manager = await getBotManager();
    return manager.getMessages(params);
  });

  ipcBridge.bots.sendMessage.provider(async (params) => {
    const orchestrator = await getBotOrchestrator();
    return orchestrator.sendMessage(params);
  });

  ipcBridge.bots.getTasks.provider(async (params) => {
    const manager = await getBotManager();
    return manager.getTasks(params);
  });
}
