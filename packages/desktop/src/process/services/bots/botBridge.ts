/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { resolveActionCard } from './actionCardService';
import { getBotDatabase, getBotManager } from './botManager';
import { createBotOrchestrator, type BotOrchestrator } from './botOrchestrator';
import { createBotMemoryManager } from './memoryService';
import { getSchedulerService } from './schedulerService';
import { submitSecureForm } from './secureFormService';
import { getEmailManager } from '@process/services/email/emailManager';
import { getVaultService } from '@process/services/vault/vaultService';

let orchestratorPromise: Promise<BotOrchestrator> | null = null;

export function getBotOrchestrator(): Promise<BotOrchestrator> {
  if (!orchestratorPromise) {
    orchestratorPromise = Promise.all([getBotManager(), getBotDatabase()])
      .then(([manager, db]) => {
        const memory = createBotMemoryManager(db);
        return createBotOrchestrator(manager, { memory });
      })
      .catch((error: unknown) => {
        orchestratorPromise = null;
        throw error;
      });
  }
  return orchestratorPromise;
}

const emitVaultChanged = (): void => {
  ipcBridge.bots.vaultChanged.emit({});
};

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

  ipcBridge.bots.listVaultItems.provider(async () => {
    const vault = await getVaultService();
    return vault.listVaultItems();
  });

  ipcBridge.bots.createVaultItem.provider(async (params) => {
    const vault = await getVaultService();
    const created = vault.createVaultItem({
      kind: params.kind,
      label: params.label,
      ...(params.hint !== undefined ? { hint: params.hint } : {}),
      fields: params.fields,
    });
    emitVaultChanged();
    return { id: created.id };
  });

  ipcBridge.bots.updateVaultItem.provider(async (params) => {
    const vault = await getVaultService();
    vault.updateVaultItem(params.id, {
      ...(params.label !== undefined ? { label: params.label } : {}),
      ...(params.hint !== undefined ? { hint: params.hint } : {}),
      ...(params.fields !== undefined ? { fields: params.fields } : {}),
    });
    emitVaultChanged();
  });

  ipcBridge.bots.deleteVaultItem.provider(async ({ id }) => {
    const vault = await getVaultService();
    vault.deleteVaultItem(id);
    emitVaultChanged();
  });

  ipcBridge.bots.revealVaultItem.provider(async ({ id }) => {
    const vault = await getVaultService();
    return vault.revealVaultItem(id);
  });

  ipcBridge.bots.submitSecureForm.provider(async (params) => {
    const [manager, vault] = await Promise.all([getBotManager(), getVaultService()]);
    submitSecureForm({ botManager: manager, vault, onVaultChanged: emitVaultChanged }, params);
  });

  ipcBridge.bots.getEmailConfig.provider(async ({ botId }) => {
    const manager = await getEmailManager();
    return manager.getEmailConfig({ botId });
  });

  ipcBridge.bots.setEmailConfig.provider(async (params) => {
    const manager = await getEmailManager();
    return await manager.setEmailConfig(params);
  });

  ipcBridge.bots.listSchedules.provider(async ({ botId }) => {
    const scheduler = await getSchedulerService();
    return scheduler.listSchedules({ botId });
  });

  ipcBridge.bots.createSchedule.provider(async (params) => {
    const scheduler = await getSchedulerService();
    return scheduler.createSchedule(params);
  });

  ipcBridge.bots.updateSchedule.provider(async (params) => {
    const scheduler = await getSchedulerService();
    return scheduler.updateSchedule(params);
  });

  ipcBridge.bots.deleteSchedule.provider(async ({ id }) => {
    const scheduler = await getSchedulerService();
    scheduler.deleteSchedule({ id });
  });

  ipcBridge.bots.resolveActionCard.provider(async (params) => {
    const [botManager, emailManager] = await Promise.all([getBotManager(), getEmailManager()]);
    return await resolveActionCard({ botManager, emailManager }, params);
  });
}
