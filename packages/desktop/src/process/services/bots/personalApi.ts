/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { BotActionCardMeta, BotEmailComposePayload } from '@/common/types/bot';
import type { EmailMessageDetail, EmailSummary } from '@process/services/email/emailConnector';

const DEFAULT_HOST = '127.0.0.1';
const MAX_REQUEST_BYTES = 512 * 1024;
const DEFAULT_MEMORY_LIMIT = 8;
const MAX_MEMORY_LIMIT = 50;
const DEFAULT_EMAIL_LIST_LIMIT = 10;
const MAX_EMAIL_LIST_LIMIT = 50;
export const MAX_PERSONAL_API_EMAIL_BODY = 4000;
export const MAX_BOT_CHAIN_DEPTH = 3;

export type PersonalApiMemory = {
  recallMemories: (
    botId: string,
    query: string,
    options?: { topK?: number }
  ) => Promise<Array<{ id: string; kind: string; content: string; score: number }>>;
};

export type PersonalApiEmail = {
  listMessages: (
    botId: string,
    params: { folder?: string; limit?: number }
  ) => Promise<EmailSummary[]> | EmailSummary[];
  readMessage: (botId: string, uid: number) => Promise<EmailMessageDetail> | EmailMessageDetail;
  sendEmail: (
    botId: string,
    params: { to: string; subject: string; bodyText: string; cc?: string }
  ) => Promise<{ messageId: string }> | { messageId: string };
};

export type PersonalApiCredentials = {
  requestCredential: (params: {
    botId: string;
    alias: string;
    reason: string;
  }) => Promise<{ status: 'stored' | 'form_posted' | 'denied' }> | { status: 'stored' | 'form_posted' | 'denied' };
};

export type PersonalApiBots = {
  findBotById: (botId: string) => { id: string; name: string } | null;
  findBotByName: (name: string) => { id: string; name: string } | null;
  appendMessage: (params: {
    botId: string;
    role: 'user' | 'bot' | 'system';
    content: string;
    kind?: 'text' | 'secure_form' | 'action_card';
    meta?: Record<string, unknown>;
  }) => { id: string };
  enqueueMessage: (params: { botId: string; content: string }) => Promise<unknown> | unknown;
};

export type PersonalApiDeps = {
  token?: string;
  host?: string;
  port?: number;
  memory?: PersonalApiMemory;
  email?: PersonalApiEmail;
  credentials?: PersonalApiCredentials;
  bots?: PersonalApiBots;
  logger?: Pick<Console, 'warn' | 'error'>;
};

export type PersonalApiHandle = {
  port: number;
  url: string;
  token: string;
  close: () => Promise<void>;
};

class PersonalApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PersonalApiError';
    this.status = status;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const safeTokenEqual = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
};

const isAuthorized = (req: IncomingMessage, token: string): boolean => {
  const authorization = req.headers.authorization;
  const headerToken = req.headers['x-aionui-personal-token'];
  const headerValue = Array.isArray(headerToken) ? headerToken[0] : headerToken;
  if (typeof authorization !== 'string' || typeof headerValue !== 'string') {
    return false;
  }
  if (!authorization.startsWith('Bearer ')) {
    return false;
  }
  const bearer = authorization.slice('Bearer '.length).trim();
  return bearer.length > 0 && safeTokenEqual(bearer, token) && safeTokenEqual(headerValue, token);
};

const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', Buffer.byteLength(payload).toString());
  res.end(payload);
};

const readJsonBody = async (req: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      throw new PersonalApiError(413, 'Request body too large');
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new PersonalApiError(400, 'Invalid JSON body');
  }
};

const clampLimit = (value: unknown, fallback: number, max: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.floor(value));
};

const readBotId = (body: Record<string, unknown>): string => {
  const botId = typeof body.bot_id === 'string' ? body.bot_id.trim() : '';
  if (!botId) {
    throw new PersonalApiError(400, 'bot_id required');
  }
  return botId;
};

const readRequiredString = (body: Record<string, unknown>, key: string, label = key): string => {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new PersonalApiError(400, `${label} required`);
  }
  return value;
};

const readOptionalString = (body: Record<string, unknown>, key: string): string | undefined => {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new PersonalApiError(400, `${key} must be a string`);
  }
  return value;
};

const sanitizeSummary = (summary: EmailSummary): EmailSummary => ({
  uid: summary.uid,
  messageId: summary.messageId,
  from: summary.from,
  to: summary.to,
  subject: summary.subject,
  date: summary.date,
  snippet: typeof summary.snippet === 'string' ? summary.snippet.slice(0, 300) : '',
  hasAttachments: Boolean(summary.hasAttachments),
});

const sanitizeDetail = (detail: EmailMessageDetail): EmailMessageDetail => {
  const bodyText = typeof detail.bodyText === 'string' ? detail.bodyText : '';
  const truncated = Boolean(detail.truncated) || bodyText.length > MAX_PERSONAL_API_EMAIL_BODY;
  return {
    uid: detail.uid,
    messageId: detail.messageId,
    from: detail.from,
    to: detail.to,
    ...(detail.cc ? { cc: detail.cc } : {}),
    subject: detail.subject,
    date: detail.date,
    bodyText: bodyText.slice(0, MAX_PERSONAL_API_EMAIL_BODY),
    truncated,
  };
};

const errorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message || 'Request failed';
  return String(error || 'Request failed');
};

const createDefaultMemory = async (): Promise<PersonalApiMemory> => {
  const [{ getBotDatabase }, { createBotMemoryManager }] = await Promise.all([
    import('./botManager'),
    import('./memoryService'),
  ]);
  const db = await getBotDatabase();
  return createBotMemoryManager(db);
};

const createDefaultEmail = async (): Promise<PersonalApiEmail> => {
  const { getEmailManager } = await import('@process/services/email/emailManager');
  const manager = await getEmailManager();
  return {
    listMessages: (botId, params) => manager.listMessages(botId, params),
    readMessage: (botId, uid) => manager.readMessage(botId, uid),
    sendEmail: (botId, params) =>
      manager.sendEmail(botId, {
        to: params.to,
        subject: params.subject,
        bodyText: params.bodyText,
        ...(params.cc !== undefined ? { cc: params.cc } : {}),
      }),
  };
};

const createDefaultCredentials = async (): Promise<PersonalApiCredentials> => {
  const [{ getBotManager }, { getVaultService }, { requestCredential }] = await Promise.all([
    import('./botManager'),
    import('@process/services/vault/vaultService'),
    import('./secureFormService'),
  ]);
  const [botManager, vault] = await Promise.all([getBotManager(), getVaultService()]);
  return {
    requestCredential: (params) => requestCredential({ botManager, vault }, params),
  };
};

const createDefaultBots = async (): Promise<PersonalApiBots> => {
  const [{ getBotManager }, { getBotOrchestrator }] = await Promise.all([
    import('./botManager'),
    import('./botBridge'),
  ]);
  const manager = await getBotManager();
  return {
    findBotById: (botId) => {
      const bot = manager.list().find((item) => item.id === botId);
      return bot ? { id: bot.id, name: bot.name } : null;
    },
    findBotByName: (name) => {
      const needle = name.trim().toLowerCase();
      if (!needle) return null;
      const bot = manager.list().find((item) => item.name.trim().toLowerCase() === needle);
      return bot ? { id: bot.id, name: bot.name } : null;
    },
    appendMessage: (params) =>
      manager.appendMessage({
        botId: params.botId,
        role: params.role,
        content: params.content,
        ...(params.kind !== undefined ? { kind: params.kind } : {}),
        ...(params.meta !== undefined ? { meta: params.meta } : {}),
      }),
    enqueueMessage: async ({ botId, content }) => {
      const orchestrator = await getBotOrchestrator();
      return await orchestrator.sendMessage({ botId, content, persistUserMessage: false });
    },
  };
};

const createRequestHandler = (params: {
  token: string;
  deps: PersonalApiDeps;
  logger: Pick<Console, 'warn' | 'error'>;
}) => {
  const { token, deps, logger } = params;
  let memoryService: Promise<PersonalApiMemory> | null = null;
  let emailService: Promise<PersonalApiEmail> | null = null;
  let credentialService: Promise<PersonalApiCredentials> | null = null;
  let botsService: Promise<PersonalApiBots> | null = null;
  // Track per-bot bot-to-bot chain depth with a TTL so later unrelated messages reset the counter.
  const chainDepths = new Map<string, { depth: number; at: number }>();
  const CHAIN_DEPTH_TTL_MS = 5 * 60_000;
  const readChainDepth = (botId: string): number => {
    const entry = chainDepths.get(botId);
    if (!entry) return 0;
    if (Date.now() - entry.at > CHAIN_DEPTH_TTL_MS) {
      chainDepths.delete(botId);
      return 0;
    }
    return entry.depth;
  };

  const getMemory = (): Promise<PersonalApiMemory> => {
    if (deps.memory) return Promise.resolve(deps.memory);
    if (!memoryService) {
      memoryService = createDefaultMemory().catch((error: unknown) => {
        memoryService = null;
        throw error;
      });
    }
    return memoryService;
  };

  const getEmail = (): Promise<PersonalApiEmail> => {
    if (deps.email) return Promise.resolve(deps.email);
    if (!emailService) {
      emailService = createDefaultEmail().catch((error: unknown) => {
        emailService = null;
        throw error;
      });
    }
    return emailService;
  };

  const getCredentials = (): Promise<PersonalApiCredentials> => {
    if (deps.credentials) return Promise.resolve(deps.credentials);
    if (!credentialService) {
      credentialService = createDefaultCredentials().catch((error: unknown) => {
        credentialService = null;
        throw error;
      });
    }
    return credentialService;
  };

  const getBots = (): Promise<PersonalApiBots> => {
    if (deps.bots) return Promise.resolve(deps.bots);
    if (!botsService) {
      botsService = createDefaultBots().catch((error: unknown) => {
        botsService = null;
        throw error;
      });
    }
    return botsService;
  };

  const handleMemorySearch = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const query = readRequiredString(body, 'query', 'query');
    const limit = clampLimit(body.limit, DEFAULT_MEMORY_LIMIT, MAX_MEMORY_LIMIT);
    const memory = await getMemory();
    const hits = await memory.recallMemories(botId, query, { topK: limit });
    return (Array.isArray(hits) ? hits : []).slice(0, limit).map((hit) => ({
      id: hit.id,
      kind: hit.kind,
      content: hit.content,
      score: hit.score,
    }));
  };

  const handleEmailList = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const folder = readOptionalString(body, 'folder');
    const limit = clampLimit(body.limit, DEFAULT_EMAIL_LIST_LIMIT, MAX_EMAIL_LIST_LIMIT);
    const email = await getEmail();
    const messages = await email.listMessages(botId, {
      ...(folder && folder.trim() ? { folder: folder.trim() } : {}),
      limit,
    });
    return (Array.isArray(messages) ? messages : []).slice(0, limit).map(sanitizeSummary);
  };

  const handleEmailRead = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const uid = body.uid;
    if (typeof uid !== 'number' || !Number.isInteger(uid) || uid <= 0) {
      throw new PersonalApiError(400, 'uid required');
    }
    const email = await getEmail();
    const detail = await email.readMessage(botId, uid);
    return sanitizeDetail(detail);
  };

  const handleEmailSend = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const to = readRequiredString(body, 'to', 'to');
    const subject = typeof body.subject === 'string' ? body.subject : '';
    const bodyText = typeof body.body_text === 'string' ? body.body_text : '';
    const cc = readOptionalString(body, 'cc');
    const email = await getEmail();
    const result = await email.sendEmail(botId, {
      to,
      subject,
      bodyText,
      ...(cc !== undefined && cc.trim() ? { cc } : {}),
    });
    return { messageId: typeof result?.messageId === 'string' ? result.messageId : '' };
  };

  const handleCredentialRequest = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const alias = readRequiredString(body, 'alias', 'alias');
    const reason = readRequiredString(body, 'reason', 'reason');
    const credentials = await getCredentials();
    const result = await credentials.requestCredential({ botId, alias, reason });
    const status = result?.status === 'stored' || result?.status === 'form_posted' ? result.status : 'denied';
    return { status };
  };

  const handleBotMessage = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const toBotName = readRequiredString(body, 'to_bot_name', 'to_bot_name').trim();
    const message = readRequiredString(body, 'message', 'message').trim();
    const bots = await getBots();
    const source = bots.findBotById(botId);
    if (!source) {
      throw new PersonalApiError(400, `Bot not found: ${botId}`);
    }
    const target = bots.findBotByName(toBotName);
    if (!target) {
      throw new PersonalApiError(404, `Bot not found: ${toBotName}`);
    }
    if (target.id === source.id) {
      throw new PersonalApiError(400, 'A bot cannot message itself');
    }
    const nextDepth = readChainDepth(source.id) + 1;
    if (nextDepth > MAX_BOT_CHAIN_DEPTH) {
      throw new PersonalApiError(400, `Bot message chain depth exceeded (max ${MAX_BOT_CHAIN_DEPTH})`);
    }
    const content = `Message from ${source.name}: ${message}`;
    bots.appendMessage({ botId: target.id, role: 'user', content, kind: 'text' });
    chainDepths.set(target.id, { depth: nextDepth, at: Date.now() });
    await bots.enqueueMessage({ botId: target.id, content });
    return { status: 'sent', targetBot: target.name };
  };

  const handleEmailComposeDraft = async (body: Record<string, unknown>): Promise<unknown> => {
    const botId = readBotId(body);
    const to = readRequiredString(body, 'to', 'to').trim();
    const subject = typeof body.subject === 'string' ? body.subject : '';
    const bodyText = typeof body.body_text === 'string' ? body.body_text : '';
    const cc = readOptionalString(body, 'cc');
    const bots = await getBots();
    const bot = bots.findBotById(botId);
    if (!bot) {
      throw new PersonalApiError(400, `Bot not found: ${botId}`);
    }
    const payload: BotEmailComposePayload = {
      to,
      subject,
      body_text: bodyText,
      ...(cc !== undefined && cc.trim() ? { cc: cc.trim() } : {}),
    };
    const meta: BotActionCardMeta = {
      cardType: 'email_compose',
      payload,
      status: 'pending',
    };
    bots.appendMessage({
      botId,
      role: 'bot',
      content: `Email draft to ${to}: ${subject || '(no subject)'}`,
      kind: 'action_card',
      meta: { ...meta, payload: { ...payload } },
    });
    return { status: 'card_posted' };
  };

  const handleAction = async (body: Record<string, unknown>): Promise<unknown> => {
    const action = body.action;
    if (action === 'email.list') return await handleEmailList(body);
    if (action === 'email.read') return await handleEmailRead(body);
    if (action === 'email.send') return await handleEmailSend(body);
    if (action === 'email.compose_draft') return await handleEmailComposeDraft(body);
    if (action === 'credential.request') return await handleCredentialRequest(body);
    if (action === 'bot.message') return await handleBotMessage(body);
    throw new PersonalApiError(400, 'Unknown action');
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (!isAuthorized(req, token)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    try {
      const parsed = await readJsonBody(req);
      if (!isRecord(parsed)) {
        throw new PersonalApiError(400, 'Invalid request body');
      }
      const result =
        typeof parsed.action === 'string'
          ? await handleAction(parsed)
          : 'query' in parsed
            ? await handleMemorySearch(parsed)
            : ((): never => {
                throw new PersonalApiError(400, 'Invalid request');
              })();
      sendJson(res, 200, result);
    } catch (error) {
      const message = errorMessage(error).split(token).join('[REDACTED]');
      const status =
        error instanceof PersonalApiError
          ? error.status
          : /bot_id|required|not enabled|not found|Invalid|must be/i.test(message)
            ? 400
            : 500;
      if (status >= 500) {
        logger.error('[personal-api] Request failed:', message);
      }
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      } else {
        res.end();
      }
    }
  };
};

let activeHandle: PersonalApiHandle | null = null;
let startingPromise: Promise<PersonalApiHandle> | null = null;

/**
 * Start the localhost personal API server on an ephemeral port and publish its
 * URL/token to process.env so the backend's built-in MCP child inherits them.
 */
export async function startPersonalApi(deps: PersonalApiDeps = {}): Promise<PersonalApiHandle> {
  if (activeHandle) return activeHandle;
  if (startingPromise) return startingPromise;

  const start = async (): Promise<PersonalApiHandle> => {
    const host = deps.host ?? DEFAULT_HOST;
    const token = deps.token ?? randomBytes(32).toString('hex');
    const logger = deps.logger ?? console;
    const handler = createRequestHandler({ token, deps, logger });
    const server: Server = createServer((req, res) => {
      void handler(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(deps.port ?? 0, host);
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Personal API failed to bind a TCP port');
    }
    const port = address.port;
    const url = `http://${host}:${port}`;
    const previousUrl = process.env.AIONUI_PERSONAL_API_URL;
    const previousToken = process.env.AIONUI_PERSONAL_API_TOKEN;
    process.env.AIONUI_PERSONAL_API_URL = url;
    process.env.AIONUI_PERSONAL_API_TOKEN = token;

    let closing = false;
    const handle: PersonalApiHandle = {
      port,
      url,
      token,
      close: async () => {
        if (closing) return;
        closing = true;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        });
        if (activeHandle === handle) {
          activeHandle = null;
        }
        if (process.env.AIONUI_PERSONAL_API_URL === url) {
          if (previousUrl === undefined) {
            delete process.env.AIONUI_PERSONAL_API_URL;
          } else {
            process.env.AIONUI_PERSONAL_API_URL = previousUrl;
          }
        }
        if (process.env.AIONUI_PERSONAL_API_TOKEN === token) {
          if (previousToken === undefined) {
            delete process.env.AIONUI_PERSONAL_API_TOKEN;
          } else {
            process.env.AIONUI_PERSONAL_API_TOKEN = previousToken;
          }
        }
      },
    };
    activeHandle = handle;
    return handle;
  };

  startingPromise = start().finally(() => {
    startingPromise = null;
  });
  return await startingPromise;
}

/**
 * Stop the active personal API server (primarily for shutdown/tests).
 */
export async function stopPersonalApi(): Promise<void> {
  if (startingPromise) {
    try {
      await startingPromise;
    } catch {
      // Ignore startup failures while stopping.
    }
  }
  const handle = activeHandle;
  if (handle) {
    await handle.close();
  }
}

export function getPersonalApiHandle(): PersonalApiHandle | null {
  return activeHandle;
}
