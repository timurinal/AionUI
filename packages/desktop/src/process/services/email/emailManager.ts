/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { uuid } from '@/common/utils';
import type { ISqliteDriver } from '@process/services/database/drivers/ISqliteDriver';
import type { BotManager } from '@process/services/bots/botManager';
import type { VaultService } from '@process/services/vault/vaultService';
import {
  createEmailConnector,
  type EmailConnector,
  type EmailConnectorConfig,
  type EmailConnectorDeps,
  type EmailMessageDetail,
  type EmailSummary,
  type EmailVerifyResult,
  type SendEmailParams,
  type SendEmailResult,
} from './emailConnector';

export type EmailConfigView = {
  enabled: boolean;
  imap: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    vaultItemId?: string;
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    vaultItemId?: string;
  };
  pollIntervalSec: number;
  triggerPrompt?: string;
  lastError?: string;
};

export type EmailConfigInput = {
  enabled?: boolean;
  imap: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
  };
  pollIntervalSec: number;
  triggerPrompt?: string;
};

export type SetEmailConfigParams = {
  botId: string;
  config: EmailConfigInput;
  imapPassword?: string;
  smtpPassword?: string;
};

export type EmailManagerDeps = {
  db: ISqliteDriver;
  vault: Pick<
    VaultService,
    'createVaultItem' | 'updateVaultItem' | 'findVaultItemByLabel' | 'listVaultItems' | 'revealVaultItem'
  >;
  botManager?: Pick<BotManager, 'appendMessage' | 'list'>;
  onNewMessages?: (botId: string, messages: EmailSummary[]) => void | Promise<void>;
  sendToBot?: (params: { botId: string; content: string }) => Promise<unknown> | unknown;
  createConnector?: (config: EmailConnectorConfig, deps: EmailConnectorDeps) => EmailConnector;
  createImapClient?: EmailConnectorDeps['createImapClient'];
  createSmtpTransport?: EmailConnectorDeps['createSmtpTransport'];
  onVaultChanged?: () => void;
  now?: () => number;
};

export type EmailManager = {
  getEmailConfig: (params: { botId: string }) => EmailConfigView | null;
  setEmailConfig: (params: SetEmailConfigParams) => Promise<EmailVerifyResult>;
  getConnector: (botId: string) => Promise<EmailConnector | null>;
  listMessages: (botId: string, options?: { folder?: string; limit?: number }) => Promise<EmailSummary[]>;
  readMessage: (botId: string, uid: number, options?: { folder?: string }) => Promise<EmailMessageDetail>;
  sendEmail: (botId: string, params: SendEmailParams) => Promise<SendEmailResult>;
  startAll: () => Promise<void>;
  stopAll: () => void;
  pollOnce: (botId: string) => Promise<EmailSummary[]>;
};

type ConnectorRow = {
  id: string;
  bot_id: string;
  kind: string;
  config: string;
  enabled: number;
  created_at: number;
  updated_at: number;
};

const EMAIL_CONNECTOR_KIND = 'email';
const DEFAULT_FOLDER = 'INBOX';
const DEFAULT_POLL_INTERVAL_SEC = 60;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readEndpointConfig = (value: Record<string, unknown>): EmailConfigView['imap'] | null => {
  if (typeof value.host !== 'string' || typeof value.user !== 'string') return null;
  if (typeof value.port !== 'number' || !Number.isFinite(value.port)) return null;
  return {
    host: value.host,
    port: value.port,
    secure: value.secure !== false,
    user: value.user,
    ...(typeof value.vaultItemId === 'string' && value.vaultItemId ? { vaultItemId: value.vaultItemId } : {}),
  };
};

const parseStoredConfig = (raw: string): EmailConfigView | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const imap = isRecord(parsed.imap) ? parsed.imap : null;
  const smtp = isRecord(parsed.smtp) ? parsed.smtp : null;
  if (!imap || !smtp) return null;
  const imapConfig = readEndpointConfig(imap);
  const smtpConfig = readEndpointConfig(smtp);
  if (!imapConfig || !smtpConfig) return null;
  const pollIntervalSec =
    typeof parsed.pollIntervalSec === 'number' && Number.isFinite(parsed.pollIntervalSec) && parsed.pollIntervalSec > 0
      ? parsed.pollIntervalSec
      : DEFAULT_POLL_INTERVAL_SEC;
  const triggerPrompt =
    typeof parsed.triggerPrompt === 'string' && parsed.triggerPrompt.trim() ? parsed.triggerPrompt.trim() : undefined;
  return {
    enabled: parsed.enabled === true,
    imap: imapConfig,
    smtp: smtpConfig,
    pollIntervalSec,
    ...(triggerPrompt ? { triggerPrompt } : {}),
    ...(typeof parsed.lastError === 'string' && parsed.lastError ? { lastError: parsed.lastError } : {}),
  };
};

const toConnectorConfig = (stored: EmailConfigView): EmailConnectorConfig => {
  const imapVaultItemId = stored.imap.vaultItemId;
  const smtpVaultItemId = stored.smtp.vaultItemId;
  if (!imapVaultItemId || !smtpVaultItemId) {
    throw new Error('Email config is missing stored imap/smtp credentials');
  }
  return {
    imap: {
      host: stored.imap.host,
      port: stored.imap.port,
      secure: stored.imap.secure,
      auth: { user: stored.imap.user, vaultItemId: imapVaultItemId },
    },
    smtp: {
      host: stored.smtp.host,
      port: stored.smtp.port,
      secure: stored.smtp.secure,
      auth: { user: stored.smtp.user, vaultItemId: smtpVaultItemId },
    },
    poll: {
      folder: DEFAULT_FOLDER,
      intervalSec: stored.pollIntervalSec,
      sinceUidWatermark: true,
    },
  };
};

const formatEmailNote = (messages: EmailSummary[]): string => {
  const subjects = messages
    .slice(0, 5)
    .map((message) => message.subject.trim() || '(no subject)')
    .join('; ');
  const extra = messages.length > 5 ? `; +${messages.length - 5} more` : '';
  return `New email (${messages.length}): ${subjects}${extra}`;
};

const MAX_TRIGGER_EMAIL_LINES = 5;
const MAX_TRIGGER_SNIPPET_LENGTH = 200;

/**
 * Build the message sent to the bot when new mail arrives and a trigger prompt
 * is configured: the user's prompt followed by compact summaries of new mail.
 */
export const buildEmailTriggerContent = (triggerPrompt: string, messages: EmailSummary[]): string => {
  const lines = messages.slice(0, MAX_TRIGGER_EMAIL_LINES).map((message, index) => {
    const from = message.from.replace(/\s+/g, ' ').trim() || '(unknown sender)';
    const subject = message.subject.replace(/\s+/g, ' ').trim() || '(no subject)';
    const snippet = message.snippet.replace(/\s+/g, ' ').trim().slice(0, MAX_TRIGGER_SNIPPET_LENGTH);
    return `${index + 1}. From: ${from} | Subject: ${subject}${snippet ? ` | Snippet: ${snippet}` : ''}`;
  });
  const extra =
    messages.length > MAX_TRIGGER_EMAIL_LINES ? `\n(+${messages.length - MAX_TRIGGER_EMAIL_LINES} more)` : '';
  return `${triggerPrompt.trim()}\n\nNew emails:\n${lines.join('\n')}${extra}`;
};

const defaultSendToBot = async (params: { botId: string; content: string }): Promise<unknown> => {
  const { getBotOrchestrator } = await import('@process/services/bots/botBridge');
  const orchestrator = await getBotOrchestrator();
  return await orchestrator.sendMessage(params);
};

/**
 * Create an email connector manager bound to a SQLite driver and vault service.
 */
export function createEmailManager(deps: EmailManagerDeps): EmailManager {
  const { db, vault } = deps;
  const createConnector = deps.createConnector ?? createEmailConnector;
  const now = deps.now ?? ((): number => Date.now());
  const connectors = new Map<string, EmailConnector>();

  const getRow = (botId: string): ConnectorRow | undefined =>
    db.prepare('SELECT * FROM bot_connector_configs WHERE bot_id = ? AND kind = ?').get(botId, EMAIL_CONNECTOR_KIND) as
      | ConnectorRow
      | undefined;

  const requireBot = (botId: string): void => {
    const row = db.prepare('SELECT id FROM bots WHERE id = ?').get(botId) as { id: string } | undefined;
    if (!row) {
      throw new Error(`Bot not found: ${botId}`);
    }
  };

  const emitVaultChanged = (): void => {
    if (deps.onVaultChanged) {
      deps.onVaultChanged();
      return;
    }
    ipcBridge.bots.vaultChanged.emit({});
  };

  const defaultNewMessagesHandler = async (botId: string, messages: EmailSummary[]): Promise<void> => {
    if (!deps.botManager) return;
    try {
      deps.botManager.appendMessage({
        botId,
        role: 'system',
        content: formatEmailNote(messages),
      });
    } catch (error) {
      console.warn('[email-manager] Failed to append new email note:', error);
      return;
    }
    const row = getRow(botId);
    const stored = row ? parseStoredConfig(row.config) : null;
    const triggerPrompt = stored?.triggerPrompt?.trim();
    if (!triggerPrompt) return;
    try {
      const send = deps.sendToBot ?? defaultSendToBot;
      await send({ botId, content: buildEmailTriggerContent(triggerPrompt, messages) });
    } catch (error) {
      console.warn('[email-manager] Failed to send new email trigger to bot:', error);
    }
  };

  const handleNewMessages = async (botId: string, messages: EmailSummary[]): Promise<void> => {
    if (messages.length === 0) return;
    const handler = deps.onNewMessages ?? defaultNewMessagesHandler;
    await handler(botId, messages);
  };

  const stopConnector = (botId: string): void => {
    const existing = connectors.get(botId);
    if (!existing) return;
    existing.stopPolling();
    connectors.delete(botId);
  };

  const buildConnector = (botId: string, stored: EmailConfigView): EmailConnector => {
    const config = toConnectorConfig(stored);
    return createConnector(config, {
      vault: { revealVaultItem: (id) => vault.revealVaultItem(id) },
      onNewMessages: (messages) => handleNewMessages(botId, messages),
      ...(deps.createImapClient ? { createImapClient: deps.createImapClient } : {}),
      ...(deps.createSmtpTransport ? { createSmtpTransport: deps.createSmtpTransport } : {}),
    });
  };

  const resolvePasswordVaultItem = (params: {
    botId: string;
    kind: 'imap' | 'smtp';
    user: string;
    password?: string;
    existingVaultItemId?: string;
  }): string | undefined => {
    const label = `email-${params.kind}-${params.botId}`;
    const password = params.password;
    if (password === undefined || password.length === 0) {
      return params.existingVaultItemId;
    }

    const fields = { username: params.user, password };
    if (params.existingVaultItemId) {
      try {
        vault.updateVaultItem(params.existingVaultItemId, { label, fields });
        emitVaultChanged();
        return params.existingVaultItemId;
      } catch {
        // Existing vault item may have been removed; fall through and recreate it.
      }
    }

    const byLabel = vault.findVaultItemByLabel(label);
    if (byLabel && byLabel.label === label) {
      vault.updateVaultItem(byLabel.id, { fields });
      emitVaultChanged();
      return byLabel.id;
    }

    const created = vault.createVaultItem({ kind: 'login', label, fields });
    emitVaultChanged();
    return created.id;
  };

  const persistConfig = (botId: string, stored: EmailConfigView): void => {
    const existing = getRow(botId);
    const timestamp = now();
    const serialized = JSON.stringify(stored);
    const enabled = stored.enabled ? 1 : 0;
    if (existing) {
      db.prepare(
        `UPDATE bot_connector_configs
         SET config = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      ).run(serialized, enabled, timestamp, existing.id);
      return;
    }
    db.prepare(
      `INSERT INTO bot_connector_configs (id, bot_id, kind, config, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(uuid(36), botId, EMAIL_CONNECTOR_KIND, serialized, enabled, timestamp, timestamp);
  };

  const getEmailConfig: EmailManager['getEmailConfig'] = ({ botId }) => {
    const row = getRow(botId);
    if (!row) return null;
    const stored = parseStoredConfig(row.config);
    if (!stored) return null;
    return { ...stored, enabled: row.enabled === 1 };
  };

  const startConnector = (botId: string, stored: EmailConfigView): EmailConnector => {
    stopConnector(botId);
    const connector = buildConnector(botId, stored);
    connectors.set(botId, connector);
    connector.startPolling();
    return connector;
  };

  const setEmailConfig: EmailManager['setEmailConfig'] = async (params) => {
    requireBot(params.botId);
    const existing = getEmailConfig({ botId: params.botId });
    const imapVaultItemId = resolvePasswordVaultItem({
      botId: params.botId,
      kind: 'imap',
      user: params.config.imap.user,
      ...(params.imapPassword !== undefined ? { password: params.imapPassword } : {}),
      ...(existing?.imap.vaultItemId ? { existingVaultItemId: existing.imap.vaultItemId } : {}),
    });
    const smtpVaultItemId = resolvePasswordVaultItem({
      botId: params.botId,
      kind: 'smtp',
      user: params.config.smtp.user,
      ...(params.smtpPassword !== undefined ? { password: params.smtpPassword } : {}),
      ...(existing?.smtp.vaultItemId ? { existingVaultItemId: existing.smtp.vaultItemId } : {}),
    });

    const enabled = params.config.enabled ?? true;
    const triggerPrompt =
      params.config.triggerPrompt !== undefined
        ? params.config.triggerPrompt.trim() || undefined
        : existing?.triggerPrompt;
    const next: EmailConfigView = {
      enabled,
      imap: {
        host: params.config.imap.host,
        port: params.config.imap.port,
        secure: params.config.imap.secure,
        user: params.config.imap.user,
        ...(imapVaultItemId ? { vaultItemId: imapVaultItemId } : {}),
      },
      smtp: {
        host: params.config.smtp.host,
        port: params.config.smtp.port,
        secure: params.config.smtp.secure,
        user: params.config.smtp.user,
        ...(smtpVaultItemId ? { vaultItemId: smtpVaultItemId } : {}),
      },
      pollIntervalSec: params.config.pollIntervalSec,
      ...(triggerPrompt ? { triggerPrompt } : {}),
    };
    persistConfig(params.botId, next);
    stopConnector(params.botId);

    let verifyResult: EmailVerifyResult;
    let connector: EmailConnector | null = null;
    if (imapVaultItemId && smtpVaultItemId) {
      connector = buildConnector(params.botId, next);
      verifyResult = await connector.verifyConnection();
    } else {
      verifyResult = {
        imap: false,
        smtp: false,
        detail: 'Email passwords are required before verification.',
      };
    }

    const storedWithStatus: EmailConfigView = {
      ...next,
      ...(verifyResult.detail && (!verifyResult.imap || !verifyResult.smtp) ? { lastError: verifyResult.detail } : {}),
    };
    persistConfig(params.botId, storedWithStatus);

    if (enabled && connector) {
      connectors.set(params.botId, connector);
      connector.startPolling();
    }

    return verifyResult;
  };

  const getConnector: EmailManager['getConnector'] = async (botId) => {
    const row = getRow(botId);
    if (!row || row.enabled !== 1) return null;
    const stored = parseStoredConfig(row.config);
    if (!stored) return null;
    const cached = connectors.get(botId);
    if (cached) return cached;
    try {
      const connector = buildConnector(botId, { ...stored, enabled: true });
      connectors.set(botId, connector);
      return connector;
    } catch (error) {
      console.warn('[email-manager] Failed to build connector:', error);
      return null;
    }
  };

  const requireEnabledConnector = async (botId: string): Promise<EmailConnector> => {
    const connector = await getConnector(botId);
    if (!connector) {
      throw new Error('Email connector is not enabled for this bot');
    }
    return connector;
  };

  const listMessages: EmailManager['listMessages'] = async (botId, options = {}) => {
    const connector = await requireEnabledConnector(botId);
    return await connector.listMessages(options);
  };

  const readMessage: EmailManager['readMessage'] = async (botId, uid, options = {}) => {
    const connector = await requireEnabledConnector(botId);
    return await connector.readMessage(uid, options);
  };

  const sendEmail: EmailManager['sendEmail'] = async (botId, params) => {
    const connector = await requireEnabledConnector(botId);
    return await connector.sendEmail(params);
  };

  const startAll: EmailManager['startAll'] = async () => {
    const rows = db
      .prepare('SELECT * FROM bot_connector_configs WHERE kind = ? AND enabled = 1')
      .all(EMAIL_CONNECTOR_KIND) as ConnectorRow[];
    for (const row of rows) {
      const stored = parseStoredConfig(row.config);
      if (!stored) continue;
      if (connectors.has(row.bot_id)) continue;
      try {
        startConnector(row.bot_id, { ...stored, enabled: true });
      } catch (error) {
        console.warn(`[email-manager] Failed to start polling for bot ${row.bot_id}:`, error);
      }
    }
  };

  const stopAll: EmailManager['stopAll'] = () => {
    for (const botId of Array.from(connectors.keys())) {
      stopConnector(botId);
    }
  };

  const pollOnce: EmailManager['pollOnce'] = async (botId) => {
    const connector = await requireEnabledConnector(botId);
    const messages = await connector.pollOnce();
    if (messages.length > 0) {
      await handleNewMessages(botId, messages);
    }
    return messages;
  };

  return {
    getEmailConfig,
    setEmailConfig,
    getConnector,
    listMessages,
    readMessage,
    sendEmail,
    startAll,
    stopAll,
    pollOnce,
  };
}

let defaultManagerPromise: Promise<EmailManager> | null = null;

async function openDefaultEmailManager(): Promise<EmailManager> {
  const [{ getBotDatabase, getBotManager }, { getVaultService }, { getBotOrchestrator }] = await Promise.all([
    import('@process/services/bots/botManager'),
    import('@process/services/vault/vaultService'),
    import('@process/services/bots/botBridge'),
  ]);
  const [db, manager, vault] = await Promise.all([getBotDatabase(), getBotManager(), getVaultService()]);
  return createEmailManager({
    db,
    vault,
    botManager: manager,
    sendToBot: async ({ botId, content }) => {
      const orchestrator = await getBotOrchestrator();
      return await orchestrator.sendMessage({ botId, content });
    },
  });
}

export function getEmailManager(): Promise<EmailManager> {
  if (!defaultManagerPromise) {
    defaultManagerPromise = openDefaultEmailManager().catch((error: unknown) => {
      defaultManagerPromise = null;
      throw error;
    });
  }
  return defaultManagerPromise;
}

export function closeEmailManager(): void {
  if (defaultManagerPromise) {
    void defaultManagerPromise.then((manager) => manager.stopAll()).catch((): void => {});
  }
  defaultManagerPromise = null;
}

export async function startEmailPolling(): Promise<void> {
  const manager = await getEmailManager();
  await manager.startAll();
}
