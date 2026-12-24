/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ImapFlow } from 'imapflow';
import type {
  FetchMessageObject,
  FetchQueryObject,
  ImapFlowOptions,
  MessageEnvelopeObject,
  MessageRange,
  MessageStructureObject,
  SearchObject,
} from 'imapflow';
import * as nodemailer from 'nodemailer';
import type { VaultItemFields } from '@process/services/vault/vaultService';

export type EmailConnectorConfig = {
  imap: {
    host: string;
    port: number;
    secure: boolean;
    auth: {
      user: string;
      vaultItemId: string;
    };
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    auth: {
      user: string;
      vaultItemId: string;
    };
  };
  poll: {
    folder: string;
    intervalSec: number;
    sinceUidWatermark: boolean;
  };
};

export type EmailSummary = {
  uid: number;
  messageId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  hasAttachments: boolean;
};

export type EmailMessageDetail = {
  uid: number;
  messageId: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string;
  bodyText: string;
  truncated: boolean;
};

export type EmailListOptions = {
  folder?: string;
  limit?: number;
};

export type EmailReadOptions = {
  folder?: string;
};

export type EmailVerifyResult = {
  imap: boolean;
  smtp: boolean;
  detail?: string;
};

export type SendEmailParams = {
  to: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  cc?: string;
  bcc?: string;
};

export type SendEmailResult = {
  messageId: string;
};

export type EmailVault = {
  revealVaultItem: (id: string) => VaultItemFields;
};

export type NewMessagesHandler = (messages: EmailSummary[]) => void | Promise<void>;

export type EmailImapClient = {
  connect: () => Promise<void>;
  logout: () => Promise<void>;
  getMailboxLock: (path: string) => Promise<{ release: () => void }>;
  search: (query: SearchObject) => Promise<number[] | false | undefined>;
  fetch: (range: MessageRange, query: FetchQueryObject) => AsyncIterable<FetchMessageObject>;
};

export type EmailSmtpTransportOptions = {
  host: string;
  port: number;
  secure: boolean;
  auth: {
    user: string;
    pass: string;
  };
  logger: false;
  debug: false;
};

export type EmailSmtpMail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  cc?: string;
  bcc?: string;
};

export type EmailSmtpTransport = {
  sendMail: (mail: EmailSmtpMail) => Promise<{ messageId?: string }>;
  verify: () => Promise<void>;
};

export type EmailConnectorDeps = {
  vault: EmailVault;
  onNewMessages?: NewMessagesHandler;
  createImapClient?: (options: ImapFlowOptions) => EmailImapClient;
  createSmtpTransport?: (options: EmailSmtpTransportOptions) => EmailSmtpTransport;
};

export type EmailConnector = {
  verifyConnection: () => Promise<EmailVerifyResult>;
  pollOnce: () => Promise<EmailSummary[]>;
  listMessages: (options?: EmailListOptions) => Promise<EmailSummary[]>;
  readMessage: (uid: number, options?: EmailReadOptions) => Promise<EmailMessageDetail>;
  sendEmail: (params: SendEmailParams) => Promise<SendEmailResult>;
  startPolling: (onNewMessages?: NewMessagesHandler) => void;
  stopPolling: () => void;
};

export class EmailConnectorError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = 'EmailConnectorError';
    this.stage = stage;
  }
}

const MAX_SOURCE_BYTES = 64 * 1024;
const MAX_READ_SOURCE_BYTES = 512 * 1024;
const MAX_SNIPPET_LENGTH = 300;
export const MAX_EMAIL_BODY_LENGTH = 4000;
const DEFAULT_LIST_LIMIT = 10;
const MAX_LIST_LIMIT = 50;
const POLL_FALLBACK_INTERVAL_MS = 30_000;

/**
 * Replace every occurrence of known secret values in a string.
 */
export function redactSecrets(str: string, values: readonly (string | null | undefined)[]): string {
  const secrets = [
    ...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0)),
  ].toSorted((a, b) => b.length - a.length);
  let result = str;
  for (const secret of secrets) {
    result = result.split(secret).join('[REDACTED]');
  }
  return result;
}

const buildAuthSecrets = (user: string, password: string): string[] => [
  password,
  Buffer.from(`\0${user}\0${password}`, 'utf8').toString('base64'),
];

const formatErrorText = (error: unknown, secrets: readonly string[]): string => {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw, secrets);
};

const toConnectorError = (stage: string, error: unknown, secrets: readonly string[]): EmailConnectorError => {
  if (error instanceof EmailConnectorError) {
    return new EmailConnectorError(error.stage, redactSecrets(error.message, secrets));
  }
  return new EmailConnectorError(stage, `[Email] ${stage} failed: ${formatErrorText(error, secrets)}`);
};

const createDefaultImapClient = (options: ImapFlowOptions): EmailImapClient => {
  const client = new ImapFlow(options);
  return {
    connect: () => client.connect(),
    logout: () => client.logout(),
    getMailboxLock: async (path) => {
      const lock = await client.getMailboxLock(path);
      return { release: () => lock.release() };
    },
    search: async (query) => (await client.search(query)) as number[] | false | undefined,
    fetch: (range, query) => client.fetch(range, query),
  };
};

const createDefaultSmtpTransport = (options: EmailSmtpTransportOptions): EmailSmtpTransport => {
  const transporter = nodemailer.createTransport(options);
  return {
    sendMail: async (mail) => {
      const info = await transporter.sendMail(mail);
      return { messageId: typeof info?.messageId === 'string' ? info.messageId : '' };
    },
    verify: async () => {
      await transporter.verify();
    },
  };
};

const decodeBase64 = (input: string): string => {
  try {
    return Buffer.from(input.replace(/\s+/g, ''), 'base64').toString('utf8');
  } catch {
    return '';
  }
};

const decodeQuotedPrintable = (input: string): string => {
  const softened = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < softened.length; index += 1) {
    const char = softened[index];
    if (char === '=' && index + 2 < softened.length) {
      const hex = softened.slice(index + 1, index + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
        continue;
      }
    }
    const encoded = Buffer.from(char, 'utf8');
    for (const byte of encoded) bytes.push(byte);
  }
  return Buffer.from(bytes).toString('utf8');
};

const decodeHtmlEntities = (html: string): string =>
  html
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

const htmlToText = (html: string): string =>
  decodeHtmlEntities(
    html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  );

type MimeHeaders = Record<string, string>;

const parseMimePart = (raw: string): { headers: MimeHeaders; body: string } => {
  const normalized = raw.replace(/\r\n/g, '\n');
  const separatorIndex = normalized.indexOf('\n\n');
  const headerBlock = separatorIndex >= 0 ? normalized.slice(0, separatorIndex) : '';
  const body = separatorIndex >= 0 ? normalized.slice(separatorIndex + 2) : normalized;
  const headers: MimeHeaders = {};
  let currentKey = '';
  for (const line of headerBlock.split('\n')) {
    if (/^[ \t]/.test(line) && currentKey) {
      headers[currentKey] = `${headers[currentKey]} ${line.trim()}`;
      continue;
    }
    const colonIndex = line.indexOf(':');
    if (colonIndex <= 0) continue;
    const key = line.slice(0, colonIndex).trim().toLowerCase();
    headers[key] = line.slice(colonIndex + 1).trim();
    currentKey = key;
  }
  return { headers, body };
};

const extractBoundary = (contentType: string): string | null => {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return match ? (match[1] ?? match[2] ?? null) : null;
};

const collectTextParts = (raw: string, textParts: string[], htmlParts: string[], depth = 0): void => {
  if (depth > 8) return;
  const part = parseMimePart(raw);
  const contentType = part.headers['content-type'] ?? 'text/plain';
  const mediaType = contentType.split(';')[0].trim().toLowerCase();

  if (mediaType.startsWith('multipart/')) {
    const boundary = extractBoundary(contentType);
    if (!boundary) return;
    const chunks = part.body.split(`--${boundary}`);
    for (const rawChunk of chunks.slice(1)) {
      if (rawChunk.startsWith('--')) break;
      const chunk = rawChunk.replace(/^\r?\n/, '');
      if (chunk.trim()) collectTextParts(chunk, textParts, htmlParts, depth + 1);
    }
    return;
  }

  const transferEncoding = (part.headers['content-transfer-encoding'] ?? '').trim().toLowerCase();
  const decodedBody =
    transferEncoding === 'base64'
      ? decodeBase64(part.body)
      : transferEncoding === 'quoted-printable'
        ? decodeQuotedPrintable(part.body)
        : part.body;

  if (mediaType === 'text/plain') {
    textParts.push(decodedBody);
  } else if (mediaType === 'text/html') {
    htmlParts.push(decodedBody);
  }
};

const normalizeSnippet = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_LENGTH);

const extractBodyFromSource = (source: unknown): string => {
  if (!source) return '';
  let raw = '';
  if (typeof source === 'string') {
    raw = source;
  } else if (Buffer.isBuffer(source)) {
    raw = source.toString('utf8');
  } else if (source instanceof Uint8Array) {
    raw = Buffer.from(source).toString('utf8');
  }
  if (!raw) return '';
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  collectTextParts(raw, textParts, htmlParts);
  if (textParts.length > 0) {
    return textParts.join('\n').replace(/\r\n/g, '\n').trim();
  }
  if (htmlParts.length > 0) {
    return htmlToText(htmlParts.join('\n'))
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  return raw.replace(/\r\n/g, '\n').trim();
};

const extractSnippetFromSource = (source: unknown): string => {
  if (!source) return '';
  let raw = '';
  if (typeof source === 'string') {
    raw = source;
  } else if (Buffer.isBuffer(source)) {
    raw = source.toString('utf8');
  } else if (source instanceof Uint8Array) {
    raw = Buffer.from(source).toString('utf8');
  }
  if (!raw) return '';
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  collectTextParts(raw, textParts, htmlParts);
  if (textParts.length > 0) {
    return normalizeSnippet(textParts.join(' '));
  }
  if (htmlParts.length > 0) {
    return normalizeSnippet(htmlToText(htmlParts.join(' ')));
  }
  return normalizeSnippet(raw);
};

const structureHasAttachments = (node?: MessageStructureObject): boolean => {
  if (!node) return false;
  const disposition = node.disposition?.toLowerCase();
  if (disposition === 'attachment') return true;
  if (node.dispositionParameters?.filename && (disposition === 'attachment' || disposition === 'inline')) {
    return true;
  }
  return (node.childNodes ?? []).some((child) => structureHasAttachments(child));
};

const formatAddress = (address: { name?: string; address?: string }): string => {
  const email = address.address ?? '';
  const name = address.name?.trim();
  if (!email) return name ?? '';
  return name ? `${name} <${email}>` : email;
};

const formatAddressList = (addresses?: Array<{ name?: string; address?: string }>): string =>
  (addresses ?? []).map(formatAddress).filter(Boolean).join(', ');

const toIsoDate = (value: Date | string | undefined): string => {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};

const mapMessageToSummary = (message: FetchMessageObject): EmailSummary => {
  const envelope: MessageEnvelopeObject = message.envelope ?? {};
  return {
    uid: message.uid,
    messageId: envelope.messageId ?? '',
    from: formatAddressList(envelope.from),
    to: formatAddressList(envelope.to),
    subject: envelope.subject ?? '',
    date: toIsoDate(envelope.date ?? message.internalDate),
    snippet: extractSnippetFromSource(message.source),
    hasAttachments: structureHasAttachments(message.bodyStructure),
  };
};

const mapMessageToDetail = (message: FetchMessageObject): EmailMessageDetail => {
  const envelope: MessageEnvelopeObject = message.envelope ?? {};
  const rawBody = extractBodyFromSource(message.source);
  const truncated = rawBody.length > MAX_EMAIL_BODY_LENGTH;
  const bodyText = truncated ? rawBody.slice(0, MAX_EMAIL_BODY_LENGTH) : rawBody;
  const cc = formatAddressList(envelope.cc);
  return {
    uid: message.uid,
    messageId: envelope.messageId ?? '',
    from: formatAddressList(envelope.from),
    to: formatAddressList(envelope.to),
    ...(cc ? { cc } : {}),
    subject: envelope.subject ?? '',
    date: toIsoDate(envelope.date ?? message.internalDate),
    bodyText,
    truncated,
  };
};

const clampListLimit = (limit?: number): number => {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return DEFAULT_LIST_LIMIT;
  return Math.min(MAX_LIST_LIMIT, Math.floor(limit));
};

/**
 * Create an IMAP/SMTP email connector backed by the encrypted vault.
 *
 * Passwords are resolved from the vault at connect time and kept only in local
 * memory for the duration of an operation. Errors are wrapped and redacted
 * before being surfaced or logged.
 */
export function createEmailConnector(config: EmailConnectorConfig, deps: EmailConnectorDeps): EmailConnector {
  const imapFactory = deps.createImapClient ?? createDefaultImapClient;
  const smtpFactory = deps.createSmtpTransport ?? createDefaultSmtpTransport;

  let watermarkUid = 0;
  const emittedUids = new Set<number>();
  let activePoll: Promise<EmailSummary[]> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const resolveVaultPassword = (vaultItemId: string): string => {
    let fields: VaultItemFields;
    try {
      fields = deps.vault.revealVaultItem(vaultItemId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new EmailConnectorError('credential', `Failed to load vault item ${vaultItemId}: ${detail}`);
    }
    const password = fields.password;
    if (typeof password !== 'string' || password.length === 0) {
      throw new EmailConnectorError('credential', `Vault item ${vaultItemId} does not contain a password`);
    }
    return password;
  };

  const buildImapOptions = (password: string): ImapFlowOptions => ({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: {
      user: config.imap.auth.user,
      pass: password,
    },
    logger: false,
    emitLogs: false,
  });

  const withImapClient = async <T>(stage: string, action: (client: EmailImapClient) => Promise<T>): Promise<T> => {
    const password = resolveVaultPassword(config.imap.auth.vaultItemId);
    const secrets = buildAuthSecrets(config.imap.auth.user, password);
    const client = imapFactory(buildImapOptions(password));
    let connected = false;
    try {
      await client.connect();
      connected = true;
      return await action(client);
    } catch (error) {
      throw toConnectorError(stage, error, secrets);
    } finally {
      if (connected) {
        try {
          await client.logout();
        } catch {
          // Ignore logout failures; connection errors are already reported above.
        }
      }
    }
  };

  const runPoll = async (): Promise<EmailSummary[]> => {
    return withImapClient('poll', async (client) => {
      const lock = await client.getMailboxLock(config.poll.folder);
      try {
        const query: SearchObject = { seen: false };
        if (config.poll.sinceUidWatermark) {
          query.uid = `${watermarkUid + 1}:*`;
        }
        const foundUids = await client.search(query);
        const rawUids = Array.isArray(foundUids) ? foundUids : [];
        const searchMaxUid = rawUids.reduce((max, uid) => (Number.isInteger(uid) && uid > max ? uid : max), 0);
        const candidateUids = rawUids
          .filter((uid) => Number.isInteger(uid) && uid > 0)
          .filter((uid) => !emittedUids.has(uid))
          .filter((uid) => !config.poll.sinceUidWatermark || uid > watermarkUid)
          .toSorted((a, b) => a - b);

        if (candidateUids.length === 0) {
          watermarkUid = Math.max(watermarkUid, searchMaxUid);
          return [];
        }

        const messages: FetchMessageObject[] = [];
        for await (const message of client.fetch(candidateUids, {
          uid: true,
          envelope: true,
          bodyStructure: true,
          source: { maxLength: MAX_SOURCE_BYTES },
        })) {
          messages.push(message);
        }
        messages.sort((a, b) => a.uid - b.uid);

        const summaries: EmailSummary[] = [];
        let maxUid = searchMaxUid;
        for (const message of messages) {
          if (!Number.isInteger(message.uid) || message.uid <= 0) continue;
          if (emittedUids.has(message.uid)) continue;
          if (config.poll.sinceUidWatermark && message.uid <= watermarkUid) continue;
          emittedUids.add(message.uid);
          maxUid = Math.max(maxUid, message.uid);
          summaries.push(mapMessageToSummary(message));
        }
        watermarkUid = Math.max(watermarkUid, maxUid);
        return summaries;
      } finally {
        lock.release();
      }
    });
  };

  const pollOnce: EmailConnector['pollOnce'] = () => {
    if (activePoll) return activePoll;
    const current = runPoll().finally(() => {
      if (activePoll === current) {
        activePoll = null;
      }
    });
    activePoll = current;
    return current;
  };

  const listMessages: EmailConnector['listMessages'] = async (options = {}) => {
    const folder = options.folder?.trim() || config.poll.folder;
    const limit = clampListLimit(options.limit);
    return withImapClient('list', async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const foundUids = await client.search({ all: true });
        const uids = (Array.isArray(foundUids) ? foundUids : [])
          .filter((uid): uid is number => Number.isInteger(uid) && uid > 0)
          .toSorted((a, b) => b - a)
          .slice(0, limit);
        if (uids.length === 0) return [];
        const messages: FetchMessageObject[] = [];
        for await (const message of client.fetch(uids, {
          uid: true,
          envelope: true,
          bodyStructure: true,
          source: { maxLength: MAX_SOURCE_BYTES },
        })) {
          messages.push(message);
        }
        return messages
          .filter((message) => Number.isInteger(message.uid) && message.uid > 0)
          .toSorted((a, b) => b.uid - a.uid)
          .map(mapMessageToSummary);
      } finally {
        lock.release();
      }
    });
  };

  const readMessage: EmailConnector['readMessage'] = async (uid, options = {}) => {
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new EmailConnectorError('read', `Invalid email uid: ${uid}`);
    }
    const folder = options.folder?.trim() || config.poll.folder;
    return withImapClient('read', async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        for await (const message of client.fetch([uid], {
          uid: true,
          envelope: true,
          bodyStructure: true,
          source: { maxLength: MAX_READ_SOURCE_BYTES },
        })) {
          if (message.uid === uid) {
            return mapMessageToDetail(message);
          }
        }
        throw new EmailConnectorError('read', `Email not found: ${uid}`);
      } finally {
        lock.release();
      }
    });
  };

  const verifyConnection: EmailConnector['verifyConnection'] = async () => {
    let imap = false;
    let smtp = false;
    const details: string[] = [];

    try {
      await withImapClient('verify-imap', async (): Promise<void> => undefined);
      imap = true;
    } catch (error) {
      details.push(`imap: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const password = resolveVaultPassword(config.smtp.auth.vaultItemId);
      const secrets = buildAuthSecrets(config.smtp.auth.user, password);
      const transport = smtpFactory({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: {
          user: config.smtp.auth.user,
          pass: password,
        },
        logger: false,
        debug: false,
      });
      try {
        await transport.verify();
        smtp = true;
      } catch (error) {
        details.push(`smtp: ${formatErrorText(error, secrets)}`);
      }
    } catch (error) {
      details.push(`smtp: ${formatErrorText(error, [])}`);
    }

    return {
      imap,
      smtp,
      ...(details.length > 0 ? { detail: details.join('; ') } : {}),
    };
  };

  const sendEmail: EmailConnector['sendEmail'] = async (params) => {
    const password = resolveVaultPassword(config.smtp.auth.vaultItemId);
    const secrets = buildAuthSecrets(config.smtp.auth.user, password);
    const transport = smtpFactory({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: {
        user: config.smtp.auth.user,
        pass: password,
      },
      logger: false,
      debug: false,
    });
    try {
      const info = await transport.sendMail({
        from: config.smtp.auth.user,
        to: params.to,
        subject: params.subject,
        text: params.bodyText,
        ...(params.bodyHtml !== undefined ? { html: params.bodyHtml } : {}),
        ...(params.cc !== undefined ? { cc: params.cc } : {}),
        ...(params.bcc !== undefined ? { bcc: params.bcc } : {}),
      });
      return { messageId: typeof info?.messageId === 'string' ? info.messageId : '' };
    } catch (error) {
      throw toConnectorError('sendEmail', error, secrets);
    }
  };

  const startPolling: EmailConnector['startPolling'] = (onNewMessages) => {
    const handler = onNewMessages ?? deps.onNewMessages;
    if (pollTimer) return;
    const intervalSec =
      Number.isFinite(config.poll.intervalSec) && config.poll.intervalSec > 0
        ? config.poll.intervalSec
        : POLL_FALLBACK_INTERVAL_MS / 1000;
    const intervalMs = Math.max(250, Math.round(intervalSec * 1000));

    pollTimer = setInterval(() => {
      if (activePoll) return;
      void pollOnce()
        .then(async (messages) => {
          if (messages.length > 0 && handler) {
            await handler(messages);
          }
        })
        .catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          console.error(`[EmailConnector] Polling failed: ${detail}`);
        });
    }, intervalMs);
  };

  const stopPolling: EmailConnector['stopPolling'] = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  return {
    verifyConnection,
    pollOnce,
    listMessages,
    readMessage,
    sendEmail,
    startPolling,
    stopPolling,
  };
}
