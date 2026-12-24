/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { VaultService } from '@process/services/vault/vaultService';
import type { BotManager, BotMessageRecord } from './botManager';
import {
  getPendingSecureForm,
  registerPendingSecureForm,
  removePendingSecureForm,
  type SecureFormMeta,
} from './secureFormRegistry';

export type SecureFormServiceDeps = {
  botManager: BotManager;
  vault: VaultService;
  onVaultChanged?: () => void;
};

export type CredentialRequestResult = {
  status: 'stored' | 'form_posted';
};

export type SubmitSecureFormParams = {
  messageId: string;
  fields: Record<string, string>;
  saveToVault: boolean;
};

const NOOP_PENDING_RESOLVER = (_status: 'stored' | 'denied'): void => {};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readMeta = (message: BotMessageRecord | null): Partial<SecureFormMeta> => {
  if (!message?.meta || !isRecord(message.meta)) return {};
  const alias = typeof message.meta.alias === 'string' ? message.meta.alias : undefined;
  const reason = typeof message.meta.reason === 'string' ? message.meta.reason : undefined;
  return {
    ...(alias !== undefined ? { alias } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
};

/**
 * Handle a credential request from the personal API. Existing vault entries
 * short-circuit to `stored`; otherwise a secure_form message is posted and a
 * pending resolver is registered for the message id.
 */
export function requestCredential(
  deps: SecureFormServiceDeps,
  params: { botId: string; alias: string; reason: string }
): CredentialRequestResult {
  const botId = params.botId.trim();
  const alias = params.alias.trim();
  const reason = params.reason.trim();
  if (!botId) {
    throw new Error('bot_id required');
  }
  if (!alias) {
    throw new Error('credential alias is required');
  }
  if (!reason) {
    throw new Error('credential reason is required');
  }

  const botExists = deps.botManager.list().some((bot) => bot.id === botId);
  if (!botExists) {
    throw new Error(`Bot not found: ${botId}`);
  }

  if (deps.vault.findVaultItemByLabel(alias)) {
    return { status: 'stored' };
  }

  const meta: SecureFormMeta = { alias, reason, status: 'pending' };
  const message = deps.botManager.appendMessage({
    botId,
    role: 'bot',
    content: `Credential requested: ${alias}`,
    kind: 'secure_form',
    meta: { alias, reason, status: meta.status },
  });

  let resolvePending = NOOP_PENDING_RESOLVER;
  void new Promise<'stored' | 'denied'>((resolve) => {
    resolvePending = resolve;
  });
  registerPendingSecureForm({
    messageId: message.id,
    botId,
    alias,
    reason,
    resolve: resolvePending,
  });
  return { status: 'form_posted' };
}

/**
 * Complete a secure_form submission. Secret values are written only to the
 * encrypted vault and never included in the message metadata or return value.
 */
export function submitSecureForm(deps: SecureFormServiceDeps, params: SubmitSecureFormParams): void {
  const pending = getPendingSecureForm(params.messageId);
  const existing = pending ? null : deps.botManager.getMessage({ id: params.messageId });
  const existingMeta = readMeta(existing);
  const alias = pending?.alias ?? existingMeta.alias;
  const reason = pending?.reason ?? existingMeta.reason ?? '';
  const botId = pending?.botId ?? existing?.bot_id;

  if (!alias || !botId) {
    throw new Error(`Secure form not found: ${params.messageId}`);
  }

  const status: 'stored' | 'denied' = params.saveToVault ? 'stored' : 'denied';
  if (params.saveToVault) {
    deps.vault.createVaultItem({
      kind: 'secret',
      label: alias,
      fields: params.fields,
    });
    deps.onVaultChanged?.();
  }

  const meta: SecureFormMeta = { alias, reason, status };
  deps.botManager.updateMessage({
    id: params.messageId,
    meta: { alias: meta.alias, reason: meta.reason, status: meta.status },
  });
  removePendingSecureForm(params.messageId);
  pending?.resolve(status);
}
