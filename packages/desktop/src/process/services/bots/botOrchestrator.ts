/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { httpRequest } from '@/common/adapter/httpBridge';
import { ClientFactory } from '@/common/api/ClientFactory';
import type { IMcpServer, IProvider, ISessionMcpServer, TProviderWithModel } from '@/common/config/storage';
import { isAionrsAssistant, type Assistant } from '@/common/types/agent/assistantTypes';
import type { Bot } from '@/common/types/bot';
import { uuid } from '@/common/utils';
import { hasSpecificModelCapability } from '@/common/utils/modelCapabilities';
import type { BotManager } from './botManager';
import {
  buildMemoryExtractionPrompt,
  parseMemoryExtraction,
  type BotMemoryManager,
  type MemoryHit,
} from './memoryService';

export const BOT_ACK_FALLBACK = 'Working on it.';
export const DEFAULT_BOT_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_BOT_POLL_TIMEOUT_MS = 10 * 60 * 1_000;
export const DEFAULT_BOT_IDLE_DELAY_MS = 5_000;

const DEFAULT_MESSAGE_LIMIT = 100;
const ACK_TIMEOUT_MS = 30_000;
const ACK_MAX_TOKENS = 120;

export type BotSendMessageResult = {
  ackMessageId: string;
  taskId: string;
};

export type BotConversationSnapshot = {
  status?: unknown;
  runtime?: {
    state?: unknown;
    is_processing?: unknown;
    isProcessing?: unknown;
    task_status?: unknown;
    taskStatus?: unknown;
  } | null;
};

export type BotConversationMessage = {
  id?: unknown;
  msg_id?: unknown;
  type?: unknown;
  position?: unknown;
  content?: unknown;
  hidden?: unknown;
  status?: unknown;
  created_at?: unknown;
};

export type BotBackendClient = {
  listProviders: () => Promise<IProvider[]>;
  listAssistants: () => Promise<Assistant[]>;
  getClientSetting: (key: string) => Promise<unknown>;
  listMcpServers?: () => Promise<IMcpServer[]>;
  createConversation: (body: Record<string, unknown>) => Promise<{ id?: unknown }>;
  sendConversationMessage: (conversationId: string, content: string) => Promise<void>;
  getConversation: (conversationId: string) => Promise<BotConversationSnapshot | null | undefined>;
  getConversationMessages: (conversationId: string) => Promise<unknown>;
};

export type ChatCompletionRequest = {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  max_tokens: number;
  temperature?: number;
};

export type ChatCompletionClient = {
  createChatCompletion: (params: ChatCompletionRequest) => Promise<unknown>;
};

export type BotOrchestratorOptions = {
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  doneIdleDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  createCompletionClient?: (provider: TProviderWithModel) => Promise<ChatCompletionClient>;
};

export type BotMemoryAdapter = Pick<BotMemoryManager, 'recallMemories' | 'rememberMemory' | 'ensureEmbedded'>;

export type BotOrchestratorDeps = {
  backend?: BotBackendClient;
  options?: BotOrchestratorOptions;
  memory?: BotMemoryAdapter;
};

export type BotOrchestrator = {
  sendMessage: (params: {
    botId: string;
    content: string;
    /** Set to false when the caller already stored the user-role message. */
    persistUserMessage?: boolean;
  }) => Promise<BotSendMessageResult>;
};

type ScheduledTask = {
  botId: string;
  taskId: string;
  conversationId: string;
  prompt: string;
  userContent: string;
};

type MemoryPromptItem = Pick<MemoryHit, 'content'>;

export const MEMORY_PROMPT_HEADER = 'What you remember about the user:';
const DEFAULT_MEMORY_TOP_K = 8;
const MEMORY_EXTRACTION_MAX_TOKENS = 600;

type AssistantTextMatch = {
  text: string;
  index: number;
};

type TaskErrorMatch = {
  message: string;
  index: number;
};

type AckResult = {
  role: 'bot' | 'system';
  content: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJsonRecord = (value: string): Record<string, unknown> | null => {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const createDefaultBackendClient = (): BotBackendClient => ({
  listProviders: async () => (await ipcBridge.mode.listProviders.invoke()) ?? [],
  listAssistants: async () => (await ipcBridge.assistants.list.invoke()) ?? [],
  getClientSetting: async (key) => {
    const data = await httpRequest<Record<string, unknown>>(
      'GET',
      `/api/settings/client?keys=${encodeURIComponent(key)}`
    );
    return data?.[key];
  },
  listMcpServers: async () => (await ipcBridge.mcpService.listServers.invoke()) ?? [],
  createConversation: async (body) => {
    const conversation = await httpRequest<{ id?: unknown }>('POST', '/api/conversations', body);
    return conversation ?? {};
  },
  sendConversationMessage: async (conversationId, content) => {
    await httpRequest<unknown>('POST', `/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      content,
    });
  },
  getConversation: async (conversationId) =>
    httpRequest<BotConversationSnapshot>('GET', `/api/conversations/${encodeURIComponent(conversationId)}`),
  getConversationMessages: async (conversationId) =>
    httpRequest<unknown>(
      'GET',
      `/api/conversations/${encodeURIComponent(conversationId)}/messages?limit=${DEFAULT_MESSAGE_LIMIT}&content_mode=compact`
    ),
});

/**
 * Format recalled memories as a prompt section. Returns an empty string when
 * there is nothing remembered so callers can omit the section entirely.
 */
export function formatMemorySection(memories: ReadonlyArray<MemoryPromptItem> = []): string {
  const contents = memories.map((memory) => memory.content.trim()).filter((content) => content.length > 0);
  if (contents.length === 0) return '';
  return [MEMORY_PROMPT_HEADER, ...contents.map((content) => `- ${content}`)].join('\n');
}

/**
 * Build the prompt used to delegate a user request to the child conversation.
 */
export function buildTaskPrompt(
  bot: Pick<Bot, 'name' | 'emoji' | 'goal' | 'workspace'> & { id?: string },
  content: string,
  memories: ReadonlyArray<MemoryPromptItem> = []
): string {
  const goal = bot.goal.trim();
  const lines = [`You are ${bot.emoji} ${bot.name}.`];
  if (goal) {
    lines.push(`Goal: ${goal}`);
  }
  const workspace = bot.workspace?.trim();
  if (workspace) {
    lines.push(`Workspace: ${workspace}`);
  }
  const memorySection = formatMemorySection(memories);
  if (memorySection) {
    lines.push('', memorySection);
  }
  lines.push('', 'Task:', content);
  lines.push(
    '',
    `Personal tools (memory_search, email_*, request_credential, email_compose_draft, message_bot) are available. You MUST include bot_id: "${bot.id ?? ''}" in every personal tool call.`
  );
  lines.push(
    'For outbound email, prefer email_compose_draft so the user reviews and approves the draft via an action card; never call email_send directly unless the user explicitly asked to send immediately.'
  );
  return lines.join('\n');
}

/**
 * Build the system prompt for the short acknowledgement completion.
 */
export function buildAckSystemPrompt(
  bot: Pick<Bot, 'name' | 'emoji' | 'goal'>,
  memories: ReadonlyArray<MemoryPromptItem> = []
): string {
  const goal = bot.goal.trim();
  const lines = [`You are ${bot.emoji} ${bot.name}.`, ...(goal ? [`Your goal: ${goal}`] : [])];
  const memorySection = formatMemorySection(memories);
  if (memorySection) {
    lines.push('', memorySection);
  }
  lines.push(
    '',
    "Write a brief, friendly acknowledgement for the user's request.",
    'Do not solve the task yet. Reply in the same language as the user, in at most one short sentence.'
  );
  return lines.join('\n');
}

/**
 * Pick the model used for direct LLM calls, preferring the bot override by
 * `<providerId>:<model>` or model name and falling back to the first configured
 * provider/model.
 */
export function resolveProviderModel(providers: IProvider[], modelId?: string): TProviderWithModel | null {
  const candidates = providers
    .filter((provider) => provider.enabled !== false)
    .map((provider) => ({
      provider,
      models: getAvailableProviderModels(provider),
    }))
    .filter((candidate) => candidate.models.length > 0);

  const requested = modelId?.trim();
  if (requested) {
    const separatorIndex = requested.indexOf(':');
    if (separatorIndex > 0) {
      const providerId = requested.slice(0, separatorIndex);
      const modelName = requested.slice(separatorIndex + 1);
      const byKey = candidates.find(
        (candidate) => candidate.provider.id === providerId && candidate.models.includes(modelName)
      );
      if (byKey) {
        return toProviderWithModel(byKey.provider, modelName);
      }
    }

    const byModel = candidates.find((candidate) => candidate.models.includes(requested));
    if (byModel) {
      return toProviderWithModel(byModel.provider, requested);
    }

    const byProvider = candidates.find((candidate) => candidate.provider.id === requested);
    if (byProvider) {
      return toProviderWithModel(byProvider.provider, byProvider.models[0]);
    }
  }

  const first = candidates[0];
  return first ? toProviderWithModel(first.provider, first.models[0]) : null;
}

/**
 * List the selectable primary models for a provider.
 */
export function getAvailableProviderModels(provider: IProvider): string[] {
  return (provider.models ?? []).filter((modelName) => {
    if (provider.model_enabled?.[modelName] === false) return false;
    const functionCalling = hasSpecificModelCapability(provider, modelName, 'function_calling');
    const excluded = hasSpecificModelCapability(provider, modelName, 'excludeFromPrimary');
    return (functionCalling === true || functionCalling === undefined) && excluded !== true;
  });
}

/**
 * Pick the assistant used for child conversations, honoring the last Guid
 * selection when it is still enabled and otherwise using the same preference
 * order as the Guid page.
 */
export function selectDefaultAssistant(assistants: Assistant[], savedPreference?: unknown): Assistant | null {
  const enabled = assistants.filter((assistant) => assistant.enabled !== false);
  if (enabled.length === 0) return null;

  if (typeof savedPreference === 'string' && savedPreference.trim()) {
    const trimmed = savedPreference.trim();
    const candidate = trimmed.startsWith('custom:') ? trimmed.slice('custom:'.length) : trimmed;
    const matched = enabled.find((assistant) => assistant.id === candidate);
    if (matched) return matched;
  }

  return (
    enabled.find((assistant) => assistant.source === 'generated' && isAionrsAssistant(assistant)) ??
    enabled.find((assistant) => isAionrsAssistant(assistant)) ??
    enabled[0]
  );
}

/**
 * Extract the last non-empty assistant markdown message from conversation rows.
 */
export function extractAssistantText(messages: BotConversationMessage[]): string | null {
  return findLatestAssistantText(messages)?.text ?? null;
}

/**
 * Extract the latest task error tip from conversation rows.
 */
export function extractTaskErrorMessage(messages: BotConversationMessage[]): string | null {
  return findLatestTaskError(messages)?.message ?? null;
}

/**
 * Extract plain text from an OpenAI-compatible chat completion response.
 */
export function extractCompletionText(response: unknown): string {
  if (!isRecord(response) || !Array.isArray(response.choices) || response.choices.length === 0) {
    return '';
  }
  const firstChoice = response.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    return '';
  }
  const content = firstChoice.message.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

const toProviderWithModel = (provider: IProvider, modelName: string): TProviderWithModel => {
  const { models: _models, ...rest } = provider;
  return { ...rest, use_model: modelName };
};

const createDefaultCompletionClient = async (provider: TProviderWithModel): Promise<ChatCompletionClient> => {
  const rotatingClient = await ClientFactory.createRotatingClient(provider, { timeout: ACK_TIMEOUT_MS });
  return rotatingClient as unknown as ChatCompletionClient;
};

const buildTaskTitle = (content: string): string => {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (firstLine ?? 'New task').slice(0, 80) || 'New task';
};

const formatErrorMessage = (error: unknown): string => {
  let message: string;
  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === 'string') {
    message = error;
  } else {
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
  }
  return message.trim() || 'Unknown error';
};

const formatTimeout = (timeoutMs: number): string => {
  if (timeoutMs < 1_000) return `${Math.max(1, Math.round(timeoutMs))}ms`;
  if (timeoutMs < 60_000) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1_000));
    return `${seconds} second${seconds === 1 ? '' : 's'}`;
  }
  const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
};

const readMessageText = (content: unknown): string | null => {
  if (typeof content === 'string') {
    const parsed = parseJsonRecord(content);
    if (parsed && typeof parsed.content === 'string') return parsed.content;
    return content;
  }
  if (isRecord(content) && typeof content.content === 'string') return content.content;
  return null;
};

const readTipError = (message: BotConversationMessage): string | null => {
  let contentRecord: Record<string, unknown> | null = null;
  let rawContent: string | null = null;
  if (typeof message.content === 'string') {
    rawContent = message.content;
    contentRecord = parseJsonRecord(message.content);
  } else if (isRecord(message.content)) {
    contentRecord = message.content;
  }

  const contentType = typeof contentRecord?.type === 'string' ? contentRecord.type : undefined;
  const isError = message.type === 'error' || contentType === 'error' || message.status === 'error';
  if (!isError) return null;

  const candidates: unknown[] = [contentRecord?.content, contentRecord?.message, contentRecord?.error, rawContent];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (isRecord(candidate) && typeof candidate.message === 'string' && candidate.message.trim()) {
      return candidate.message.trim();
    }
  }
  return 'The task failed.';
};

const normalizeConversationMessages = (raw: unknown): BotConversationMessage[] => {
  const items = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
  return items.filter(isRecord).map((item) => item as BotConversationMessage);
};

const findLatestAssistantText = (messages: BotConversationMessage[]): AssistantTextMatch | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type !== 'text' || message.position !== 'left' || message.hidden === true) continue;
    if (message.status === 'error') continue;
    const text = readMessageText(message.content)?.trim();
    if (text) return { text, index };
  }
  return null;
};

const findLatestTaskError = (messages: BotConversationMessage[]): TaskErrorMatch | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const error = readTipError(message);
    if (error) return { message: error, index };
  }
  return null;
};

const isConversationFinished = (snapshot: BotConversationSnapshot | null | undefined): boolean => {
  const runtime = snapshot?.runtime;
  if (!runtime) {
    return snapshot?.status === 'finished';
  }
  if (runtime.is_processing === true || runtime.isProcessing === true) {
    return false;
  }
  if (runtime.state === 'idle') {
    return true;
  }
  const taskStatus = runtime.task_status ?? runtime.taskStatus;
  return runtime.state === undefined && taskStatus === 'finished';
};

/**
 * Create a bot orchestrator backed by the given manager.
 * Setup for a bot is serialized, and delegated tasks for the same bot run in
 * FIFO order while their completion polling happens asynchronously.
 */
export function createBotOrchestrator(manager: BotManager, deps: BotOrchestratorDeps = {}): BotOrchestrator {
  const backend = deps.backend ?? createDefaultBackendClient();
  const pollIntervalMs = deps.options?.pollIntervalMs ?? DEFAULT_BOT_POLL_INTERVAL_MS;
  const pollTimeoutMs = deps.options?.pollTimeoutMs ?? DEFAULT_BOT_POLL_TIMEOUT_MS;
  const doneIdleDelayMs = deps.options?.doneIdleDelayMs ?? DEFAULT_BOT_IDLE_DELAY_MS;
  const sleep = deps.options?.sleep ?? defaultSleep;
  const now = deps.options?.now ?? (() => Date.now());
  const createCompletionClient = deps.options?.createCompletionClient ?? createDefaultCompletionClient;
  const memory = deps.memory;

  const setupChains = new Map<string, Promise<void>>();
  const taskChains = new Map<string, Promise<void>>();
  const pendingCounts = new Map<string, number>();
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const requireBot = (botId: string): Bot => {
    const bot = manager.list().find((item) => item.id === botId);
    if (!bot) {
      throw new Error(`Bot not found: ${botId}`);
    }
    return bot;
  };

  const clearIdleTimer = (botId: string): void => {
    const timer = idleTimers.get(botId);
    if (timer === undefined) return;
    clearTimeout(timer);
    idleTimers.delete(botId);
  };

  const scheduleIdle = (botId: string): void => {
    clearIdleTimer(botId);
    const timer = setTimeout(() => {
      idleTimers.delete(botId);
      if ((pendingCounts.get(botId) ?? 0) > 0) return;
      try {
        const current = manager.list().find((item) => item.id === botId);
        if (current?.status === 'done') {
          manager.setStatus(botId, 'idle');
        }
      } catch {
        // The bot may have been deleted before the idle delay elapsed.
      }
    }, doneIdleDelayMs);
    idleTimers.set(botId, timer);
  };

  const incrementPending = (botId: string): void => {
    pendingCounts.set(botId, (pendingCounts.get(botId) ?? 0) + 1);
  };

  const decrementPending = (botId: string): number => {
    const remaining = Math.max(0, (pendingCounts.get(botId) ?? 1) - 1);
    if (remaining === 0) {
      pendingCounts.delete(botId);
    } else {
      pendingCounts.set(botId, remaining);
    }
    return remaining;
  };

  const loadProviders = async (): Promise<IProvider[]> => {
    try {
      return await backend.listProviders();
    } catch (error) {
      console.warn('[bots] Failed to load providers:', error);
      return [];
    }
  };

  const loadMcpServers = async (): Promise<IMcpServer[]> => {
    if (!backend.listMcpServers) return [];
    try {
      return (await backend.listMcpServers()) ?? [];
    } catch (error) {
      console.warn('[bots] Failed to load MCP servers, continuing without them:', error);
      return [];
    }
  };

  const recallMemoriesSafely = async (botId: string, query: string): Promise<MemoryPromptItem[]> => {
    if (!memory) return [];
    try {
      const hits = await memory.recallMemories(botId, query, { topK: DEFAULT_MEMORY_TOP_K });
      return Array.isArray(hits) ? hits : [];
    } catch (error) {
      console.warn('[bots] Failed to recall memories, continuing without memory context:', error);
      return [];
    }
  };

  const extractMemories = async (params: {
    botId: string;
    userContent: string;
    assistantContent: string;
    sourceMessageId: string;
  }): Promise<void> => {
    if (!memory) return;
    try {
      const bot = manager.list().find((item) => item.id === params.botId);
      if (!bot) return;
      const providers = await loadProviders();
      const model = resolveProviderModel(providers, bot.model_id);
      if (!model) return;
      const client = await createCompletionClient(model);
      const prompt = buildMemoryExtractionPrompt(bot.name, [
        { role: 'user', content: params.userContent },
        { role: 'assistant', content: params.assistantContent },
      ]);
      const response = await client.createChatCompletion({
        model: model.use_model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: MEMORY_EXTRACTION_MAX_TOKENS,
        temperature: 0.2,
      });
      const extracted = parseMemoryExtraction(extractCompletionText(response));
      await Promise.all(
        extracted.map((item) =>
          memory.rememberMemory(bot.id, {
            kind: item.kind,
            content: item.content,
            sourceMessageId: params.sourceMessageId,
          })
        )
      );
      void Promise.resolve(memory.ensureEmbedded(bot.id)).catch((error: unknown) => {
        console.warn('[bots] Failed to backfill memory embeddings:', error);
      });
    } catch (error) {
      console.warn('[bots] Memory extraction failed, continuing without new memories:', error);
    }
  };

  const generateAck = async (
    bot: Bot,
    content: string,
    providers: IProvider[],
    memories: MemoryPromptItem[] = []
  ): Promise<AckResult> => {
    const model = resolveProviderModel(providers, bot.model_id);
    if (!model) {
      return { role: 'system', content: BOT_ACK_FALLBACK };
    }

    try {
      const client = await createCompletionClient(model);
      const response = await client.createChatCompletion({
        model: model.use_model,
        messages: [
          { role: 'system', content: buildAckSystemPrompt(bot, memories) },
          { role: 'user', content },
        ],
        max_tokens: ACK_MAX_TOKENS,
        temperature: 0.4,
      });
      const text = extractCompletionText(response);
      if (!text) {
        return { role: 'system', content: BOT_ACK_FALLBACK };
      }
      return { role: 'bot', content: text };
    } catch (error) {
      console.warn('[bots] Failed to generate acknowledgement, using fallback:', error);
      return { role: 'system', content: BOT_ACK_FALLBACK };
    }
  };

  const createChildConversation = async (bot: Bot, title: string, providers: IProvider[]): Promise<string> => {
    const [assistants, savedAssistantId, mcpServers] = await Promise.all([
      backend.listAssistants(),
      backend.getClientSetting('guid.lastAssistantId').catch((): undefined => undefined),
      loadMcpServers(),
    ]);
    const assistant = selectDefaultAssistant(assistants, savedAssistantId);
    if (!assistant) {
      throw new Error('No enabled assistant is configured.');
    }

    const aionrs = isAionrsAssistant(assistant);
    const model = aionrs ? resolveProviderModel(providers, bot.model_id) : null;
    if (aionrs && !model) {
      throw new Error('No model provider is configured.');
    }

    // Built-in MCP servers (browser, personal tools) are not global: normal
    // chats pass the selected built-in servers in `selected_session_mcp_servers`
    // and their ids in `assistant.conversation_overrides.mcp_ids`. Mirror that
    // here so bot child conversations get the same browser/personal tools.
    const builtinMcpServers = mcpServers.filter((server) => server.builtin === true && server.enabled !== false);
    const sessionMcpServers: ISessionMcpServer[] = builtinMcpServers.map((server) => ({
      id: server.id,
      name: server.name,
      transport: server.transport,
    }));
    const mcpIds = builtinMcpServers.map((server) => server.id);

    const workspace = bot.workspace?.trim() ?? '';
    const hasWorkspace = workspace.length > 0;
    const conversationOverrides: Record<string, unknown> = {};
    if (model) {
      conversationOverrides.model = model.use_model;
    }
    if (mcpIds.length > 0) {
      conversationOverrides.mcp_ids = mcpIds;
    }

    const body: Record<string, unknown> = {
      name: title,
      assistant: {
        id: assistant.id,
        ...(Object.keys(conversationOverrides).length > 0 ? { conversation_overrides: conversationOverrides } : {}),
      },
      extra: {
        workspace,
        custom_workspace: hasWorkspace,
        ...(sessionMcpServers.length > 0 ? { selected_session_mcp_servers: sessionMcpServers } : {}),
      },
    };
    if (model) {
      body.model = {
        provider_id: model.id,
        model: model.use_model,
      };
    }

    const conversation = await backend.createConversation(body);
    const conversationId = conversation.id;
    if (typeof conversationId !== 'string' || !conversationId.trim()) {
      throw new Error('The backend did not return a conversation id.');
    }
    return conversationId;
  };

  const waitForTaskResult = async (conversationId: string): Promise<string> => {
    const deadline = now() + pollTimeoutMs;
    const poll = async (): Promise<string> => {
      const [snapshot, rawMessages] = await Promise.all([
        backend.getConversation(conversationId),
        backend.getConversationMessages(conversationId),
      ]);
      const messages = normalizeConversationMessages(rawMessages);
      const assistant = findLatestAssistantText(messages);
      const failure = findLatestTaskError(messages);

      if (isConversationFinished(snapshot)) {
        if (failure && (!assistant || failure.index > assistant.index)) {
          throw new Error(failure.message);
        }
        if (assistant) {
          return assistant.text;
        }
      }

      if (now() >= deadline) {
        throw new Error(`The task timed out after ${formatTimeout(pollTimeoutMs)}.`);
      }
      await sleep(pollIntervalMs);
      return poll();
    };
    return await poll();
  };

  const executeTask = async ({ botId, taskId, conversationId, prompt, userContent }: ScheduledTask): Promise<void> => {
    let succeeded = false;
    try {
      manager.updateTaskStatus({ id: taskId, status: 'running' });
      manager.setStatus(botId, 'working');
      await backend.sendConversationMessage(conversationId, prompt);
      const content = await waitForTaskResult(conversationId);
      manager.updateTaskStatus({ id: taskId, status: 'done' });
      const resultMessage = manager.appendMessage({ botId, role: 'bot', content, taskId: conversationId });
      succeeded = true;
      void extractMemories({
        botId,
        userContent,
        assistantContent: content,
        sourceMessageId: resultMessage.id,
      });
    } catch (error) {
      try {
        manager.updateTaskStatus({ id: taskId, status: 'failed' });
      } catch {
        // Ignore cleanup failures if the bot or task no longer exists.
      }
      try {
        manager.appendMessage({
          botId,
          role: 'system',
          content: `Task failed: ${formatErrorMessage(error)}`,
        });
      } catch {
        // Ignore cleanup failures if the bot was deleted while the task ran.
      }
    } finally {
      const remaining = decrementPending(botId);
      if (succeeded) {
        if (remaining === 0) {
          try {
            manager.setStatus(botId, 'done');
          } catch {
            // Ignore cleanup failures if the bot was deleted while the task ran.
          }
          scheduleIdle(botId);
        }
      } else if (remaining === 0) {
        clearIdleTimer(botId);
        try {
          manager.setStatus(botId, 'blocked');
        } catch {
          // Ignore cleanup failures if the bot was deleted while the task ran.
        }
      }
    }
  };

  const scheduleTask = (task: ScheduledTask): void => {
    incrementPending(task.botId);
    const previous = taskChains.get(task.botId) ?? Promise.resolve();
    const run: Promise<void> = previous.catch((): void => {}).then((): Promise<void> => executeTask(task));
    const tail = run.catch((error) => {
      console.error('[bots] Unexpected task execution failure:', error);
    });
    taskChains.set(task.botId, tail);
    void tail.then(() => {
      if (taskChains.get(task.botId) === tail) {
        taskChains.delete(task.botId);
      }
    });
  };

  const prepareMessage = async (
    bot: Bot,
    content: string,
    persistUserMessage = true
  ): Promise<BotSendMessageResult> => {
    const botId = bot.id;
    clearIdleTimer(botId);
    if (persistUserMessage) {
      manager.appendMessage({ botId, role: 'user', content });
    }
    manager.setStatus(botId, 'thinking');

    const providers = await loadProviders();
    const memories = await recallMemoriesSafely(botId, content);
    const ack = await generateAck(bot, content, providers, memories);
    const ackMessage = manager.appendMessage({ botId, role: ack.role, content: ack.content });
    manager.setStatus(botId, 'working');

    const title = buildTaskTitle(content);
    let conversationId: string;
    try {
      conversationId = await createChildConversation(bot, title, providers);
    } catch (error) {
      const taskId = uuid(36);
      manager.createTask({ botId, id: taskId, title, status: 'failed' });
      manager.appendMessage({
        botId,
        role: 'system',
        content: `Could not start task: ${formatErrorMessage(error)}`,
      });
      if ((pendingCounts.get(botId) ?? 0) === 0) {
        manager.setStatus(botId, 'blocked');
      }
      return { ackMessageId: ackMessage.id, taskId };
    }

    manager.createTask({ botId, id: conversationId, title, status: 'queued' });
    scheduleTask({
      botId,
      taskId: conversationId,
      conversationId,
      prompt: buildTaskPrompt(bot, content, memories),
      userContent: content,
    });
    return { ackMessageId: ackMessage.id, taskId: conversationId };
  };

  const sendMessage: BotOrchestrator['sendMessage'] = async ({ botId, content, persistUserMessage = true }) => {
    requireBot(botId);
    const previous = setupChains.get(botId) ?? Promise.resolve();
    const current = previous
      .catch((): void => {})
      .then((): Promise<BotSendMessageResult> => prepareMessage(requireBot(botId), content, persistUserMessage));
    const tail: Promise<void> = current.then(
      (): void => {},
      (): void => {}
    );
    setupChains.set(botId, tail);
    void tail.then(() => {
      if (setupChains.get(botId) === tail) {
        setupChains.delete(botId);
      }
    });
    return await current;
  };

  return { sendMessage };
}
