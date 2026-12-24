#!/usr/bin/env node
/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * Built-in personal assistant MCP server for bots.
 *
 * The static MCP registration always points at this script. Dynamic endpoint
 * details arrive at runtime via environment variables (AIONUI_PERSONAL_API_URL
 * and AIONUI_PERSONAL_API_TOKEN) inherited through the process tree, mirroring
 * the browser MCP launcher's indirection.
 *
 * This server never handles plaintext credentials: credential requests post
 * to the app-local personal API, which collects and stores secrets directly.
 * All diagnostics go to stderr because stdout is the MCP protocol channel.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BUILTIN_PERSONAL_MCP_NAME } from './constants';

const logDiagnostic = (message: string): void => {
  process.stderr.write(`[builtin-mcp-personal] ${message}\n`);
};

const apiUrl = process.env.AIONUI_PERSONAL_API_URL?.trim();
const apiToken = process.env.AIONUI_PERSONAL_API_TOKEN?.trim();

if (!apiUrl || !apiToken) {
  logDiagnostic('Personal API URL or token is unavailable — refusing to start the personal MCP server.');
  process.exit(1);
}

const MAX_TOOL_STRING_LENGTH = 4000;
const API_TIMEOUT_MS = 15000;

const sanitizeText = (value: string): string => {
  return value.split(apiToken).join('[REDACTED]');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const truncateValues = (value: unknown, depth = 0): unknown => {
  if (depth > 20) return null;
  if (typeof value === 'string') {
    return value.length > MAX_TOOL_STRING_LENGTH ? `${value.slice(0, MAX_TOOL_STRING_LENGTH)}…[truncated]` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => truncateValues(item, depth + 1));
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = truncateValues(item, depth + 1);
    }
    return result;
  }
  return value;
};

const serializeResult = (value: unknown): string => {
  try {
    return JSON.stringify(truncateValues(value ?? null)) ?? 'null';
  } catch {
    return 'null';
  }
};

const postToPersonalApi = async (payload: Record<string, unknown>): Promise<unknown> => {
  let response: Response;
  try {
    response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiToken}`,
        'x-aionui-personal-token': apiToken,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(sanitizeText(`Personal API request failed: ${detail}`));
  }

  const rawBody = await response.text();
  if (!response.ok) {
    const sanitized = sanitizeText(rawBody.slice(0, 300).replace(/\s+/g, ' ').trim());
    throw new Error(`Personal API returned HTTP ${response.status}${sanitized ? `: ${sanitized}` : ''}`);
  }
  if (!rawBody.trim()) return null;
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new Error('Personal API returned invalid JSON');
  }
};

const textResult = (text: string, isError = false) => ({
  content: [{ type: 'text' as const, text }],
  ...(isError ? { isError: true } : {}),
});

const okResult = (value: unknown) => textResult(serializeResult(value));

const errorResult = (error: unknown) =>
  textResult(`Error: ${sanitizeText(error instanceof Error ? error.message : String(error))}`, true);

const registerTools = (server: McpServer): void => {
  server.tool(
    'memory_search',
    'Search the user’s personal memory store for relevant saved context. Returns a compact JSON array of matching memories.',
    {
      query: z.string().min(1).describe('Natural-language search query.'),
      limit: z.number().int().positive().max(50).optional().describe('Maximum number of memories to return.'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ query, limit, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          query,
          ...(limit !== undefined ? { limit } : {}),
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(Array.isArray(result) ? result : []);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'email_list',
    'List recent email summaries from the connected email account. Returns compact JSON with uid, sender, subject, date and snippet.',
    {
      folder: z.string().optional().describe('Mailbox folder to list, such as INBOX.'),
      limit: z.number().int().positive().max(50).optional().describe('Maximum number of messages to return.'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ folder, limit, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'email.list',
          ...(folder !== undefined ? { folder } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'email_read',
    'Read one email by its IMAP UID. Long bodies are truncated to keep the response small.',
    {
      uid: z.number().int().positive().describe('IMAP UID of the message to read.'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ uid, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'email.read',
          uid,
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'email_send',
    'Send an email through the user’s configured email connector. Returns a compact JSON result with the message id.',
    {
      to: z.string().min(1).describe('Recipient email address(es).'),
      subject: z.string().describe('Email subject line.'),
      body_text: z.string().describe('Plain-text email body.'),
      cc: z.string().optional().describe('Optional CC recipient email address(es).'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ to, subject, body_text, cc, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'email.send',
          to,
          subject,
          body_text,
          ...(cc !== undefined ? { cc } : {}),
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'email_compose_draft',
    'Prepare an email draft for the user to review and approve in chat. This does NOT send the email: it posts an action card that the user must approve or discard. Use this instead of email_send for outbound mail unless the user explicitly asked to send immediately.',
    {
      to: z.string().min(1).describe('Recipient email address(es).'),
      subject: z.string().describe('Email subject line.'),
      body_text: z.string().describe('Plain-text email body.'),
      cc: z.string().optional().describe('Optional CC recipient email address(es).'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ to, subject, body_text, cc, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'email.compose_draft',
          to,
          subject,
          body_text,
          ...(cc !== undefined ? { cc } : {}),
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'message_bot',
    'Send a message to another bot by name (case-insensitive). The target bot receives it as a chat message and processes it.',
    {
      to_bot_name: z.string().min(1).describe('Name of the target bot.'),
      message: z.string().min(1).describe('Message to send to the target bot.'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ to_bot_name, message, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'bot.message',
          to_bot_name,
          message,
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        return okResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    'request_credential',
    'Ask the user to provide a credential (alias + reason). The app prompts the user and stores any secret directly in the encrypted vault. Secret values are filled by the app directly and are NEVER returned to the model; this tool only returns a status such as form_posted, stored, or denied.',
    {
      alias: z.string().min(1).describe('Short alias naming the credential the user should provide.'),
      reason: z.string().min(1).describe('Why the credential is needed, shown to the user in the request form.'),
      bot_id: z.string().min(1).optional().describe('Identifier of the bot making the request.'),
    },
    async ({ alias, reason, bot_id }) => {
      try {
        const result = await postToPersonalApi({
          action: 'credential.request',
          alias,
          reason,
          ...(bot_id !== undefined ? { bot_id } : {}),
        });
        const rawStatus = isRecord(result) ? result.status : undefined;
        const status =
          rawStatus === 'form_posted' || rawStatus === 'stored' || rawStatus === 'denied' ? rawStatus : 'denied';
        return okResult({ status });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
};

async function main(): Promise<void> {
  const server = new McpServer({
    name: BUILTIN_PERSONAL_MCP_NAME,
    version: '1.0.0',
  });
  registerTools(server);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logDiagnostic(`Connected to personal API at ${apiUrl}`);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  logDiagnostic(`Fatal error: ${sanitizeText(detail)}`);
  process.exit(1);
});
