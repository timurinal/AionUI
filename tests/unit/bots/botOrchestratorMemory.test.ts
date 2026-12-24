/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import type { IProvider, TProviderWithModel } from '@/common/config/storage';
import type { Assistant } from '@/common/types/agent/assistantTypes';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import {
  buildAckSystemPrompt,
  buildTaskPrompt,
  createBotOrchestrator,
  MEMORY_PROMPT_HEADER,
  type BotBackendClient,
  type BotMemoryAdapter,
  type ChatCompletionClient,
  type ChatCompletionRequest,
} from '@process/services/bots/botOrchestrator';
import { createBotMemoryManager, type BotMemoryManager } from '@process/services/bots/memoryService';
import { initSchema } from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const createProvider = (): IProvider => ({
  id: 'provider-1',
  platform: 'openai',
  name: 'OpenAI',
  base_url: 'https://api.openai.com/v1',
  api_key: 'test-key',
  models: ['gpt-4o'],
  enabled: true,
});

const createAssistant = (): Assistant => ({
  id: 'assistant-aionrs',
  source: 'generated',
  name: 'Aionrs',
  name_i18n: {},
  description_i18n: {},
  enabled: true,
  sort_order: 0,
  agent_id: 'aionrs',
  agent: { type: 'aionrs', source: 'builtin' },
  enabled_skills: [],
  custom_skill_names: [],
  disabled_builtin_skills: [],
  context_i18n: {},
  prompts: [],
  prompts_i18n: {},
  models: [],
  agent_status: 'online',
  team_selectable: true,
  deletable: false,
});

const isExtractionRequest = (params: ChatCompletionRequest): boolean =>
  params.messages.some((message) => message.content.includes('Respond with ONLY a valid JSON array'));

const fakeEmbed = async (text: string): Promise<Float32Array> => {
  const lower = text.toLowerCase();
  if (lower.includes('concise')) return new Float32Array([1, 0]);
  return new Float32Array([0, 1]);
};

const drivers: TestSqliteDriver[] = [];

const createHarness = (
  options: {
    extractionError?: Error;
    extractionResponse?: string;
  } = {}
) => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  const manager: BotManager = createBotManager(driver);
  const memory: BotMemoryManager = createBotMemoryManager({
    db: driver,
    embed: fakeEmbed,
    now: () => 1_700_000_000_000,
  });
  const memoryAdapter: BotMemoryAdapter = {
    recallMemories: vi.fn(memory.recallMemories),
    rememberMemory: vi.fn(memory.rememberMemory),
    ensureEmbedded: vi.fn(memory.ensureEmbedded),
  };

  const sendConversationMessage = vi.fn(async (_conversationId: string, _content: string): Promise<void> => {});
  const backend: BotBackendClient = {
    listProviders: vi.fn(async (): Promise<IProvider[]> => [createProvider()]),
    listAssistants: vi.fn(async (): Promise<Assistant[]> => [createAssistant()]),
    getClientSetting: vi.fn(async (): Promise<unknown> => undefined),
    createConversation: vi.fn(async (): Promise<{ id?: unknown }> => ({ id: 'conversation-1' })),
    sendConversationMessage,
    getConversation: vi.fn(async () => ({
      status: 'finished',
      runtime: { state: 'idle', is_processing: false },
    })),
    getConversationMessages: vi.fn(async () => ({
      items: [{ type: 'text', position: 'left', content: { content: 'Task result' } }],
    })),
  };

  const createChatCompletion = vi.fn(async (params: ChatCompletionRequest): Promise<unknown> => {
    if (isExtractionRequest(params)) {
      if (options.extractionError) throw options.extractionError;
      return {
        choices: [
          {
            message: {
              content:
                options.extractionResponse ?? JSON.stringify([{ kind: 'fact', content: 'User prefers dark mode' }]),
            },
          },
        ],
      };
    }
    return { choices: [{ message: { content: 'On it!' } }] };
  });
  const createCompletionClient = vi.fn(
    async (_provider: TProviderWithModel): Promise<ChatCompletionClient> => ({
      createChatCompletion,
    })
  );

  const orchestrator = createBotOrchestrator(manager, {
    backend,
    memory: memoryAdapter,
    options: {
      pollIntervalMs: 1,
      pollTimeoutMs: 500,
      doneIdleDelayMs: 1000,
      createCompletionClient,
    },
  });

  return {
    driver,
    manager,
    memory,
    memoryAdapter,
    backend,
    sendConversationMessage,
    createChatCompletion,
    orchestrator,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('botOrchestrator memory integration', () => {
  it('injects recalled memories into ack and task prompts, then extracts memories from the result', async () => {
    const { manager, memory, memoryAdapter, sendConversationMessage, createChatCompletion, orchestrator } =
      createHarness();
    vi.spyOn(ipcBridge.bots.statusChanged, 'emit').mockImplementation(() => {});
    vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});

    const bot = manager.create({
      name: 'Assistant',
      emoji: '🤖',
      goal: 'Help the user',
      model_id: 'gpt-4o',
    });
    await memory.rememberMemory(bot.id, {
      kind: 'preference',
      content: 'User likes concise answers',
    });

    await orchestrator.sendMessage({ botId: bot.id, content: 'Please be concise in this reply' });

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('done');
    });

    expect(memoryAdapter.recallMemories).toHaveBeenCalledWith(bot.id, 'Please be concise in this reply', {
      topK: 8,
    });

    const ackCall = createChatCompletion.mock.calls.find(([params]) => !isExtractionRequest(params));
    expect(ackCall?.[0].messages[0].content).toContain(MEMORY_PROMPT_HEADER);
    expect(ackCall?.[0].messages[0].content).toContain('User likes concise answers');

    const sentPrompt = sendConversationMessage.mock.calls[0]?.[1] ?? '';
    expect(sentPrompt).toContain(MEMORY_PROMPT_HEADER);
    expect(sentPrompt).toContain('User likes concise answers');
    expect(sentPrompt).toContain(`bot_id: "${bot.id}"`);
    expect(sentPrompt).toContain('memory_search');
    expect(sentPrompt).toContain('email_*');
    expect(sentPrompt).toContain('request_credential');

    const extractionCall = createChatCompletion.mock.calls.find(([params]) => isExtractionRequest(params));
    expect(extractionCall?.[0].messages[0].content).toContain('Please be concise in this reply');
    expect(extractionCall?.[0].messages[0].content).toContain('Task result');

    const resultMessage = manager
      .getMessages({ botId: bot.id })
      .find((message) => message.role === 'bot' && message.content === 'Task result');
    expect(resultMessage).toBeTruthy();

    await vi.waitFor(() => {
      expect(memoryAdapter.rememberMemory).toHaveBeenCalledWith(bot.id, {
        kind: 'fact',
        content: 'User prefers dark mode',
        sourceMessageId: resultMessage?.id,
      });
    });
    expect(memory.listMemories(bot.id).some((item) => item.content === 'User prefers dark mode')).toBe(true);
    await vi.waitFor(() => {
      expect(memoryAdapter.ensureEmbedded).toHaveBeenCalledWith(bot.id);
    });
  });

  it('omits the memory section when nothing is remembered and never fails the task on extraction errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { manager, memoryAdapter, sendConversationMessage, createChatCompletion, orchestrator } = createHarness({
      extractionError: new Error('extraction unavailable'),
    });
    vi.spyOn(ipcBridge.bots.statusChanged, 'emit').mockImplementation(() => {});
    vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});

    const bot = manager.create({ name: 'Helper', emoji: '🧰', goal: 'Help', model_id: 'gpt-4o' });

    await orchestrator.sendMessage({ botId: bot.id, content: 'Do the thing' });

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('done');
    });

    expect(memoryAdapter.recallMemories).toHaveBeenCalledWith(bot.id, 'Do the thing', { topK: 8 });
    const ackCall = createChatCompletion.mock.calls.find(([params]) => !isExtractionRequest(params));
    expect(ackCall?.[0].messages[0].content).not.toContain(MEMORY_PROMPT_HEADER);
    const sentPrompt = sendConversationMessage.mock.calls[0]?.[1] ?? '';
    expect(sentPrompt).not.toContain(MEMORY_PROMPT_HEADER);
    expect(sentPrompt).toContain(`bot_id: "${bot.id}"`);

    await vi.waitFor(() => {
      expect(createChatCompletion.mock.calls.some(([params]) => isExtractionRequest(params))).toBe(true);
    });
    expect(memoryAdapter.rememberMemory).not.toHaveBeenCalled();
    expect(manager.getMessages({ botId: bot.id }).some((message) => message.content.startsWith('Task failed'))).toBe(
      false
    );
    expect(warn).toHaveBeenCalledWith(
      '[bots] Memory extraction failed, continuing without new memories:',
      expect.any(Error)
    );
  });

  it('builds prompt helpers with optional memory sections while preserving defaults', () => {
    const bot = { id: 'bot-1', name: 'Nova', emoji: '✨', goal: 'Be useful' };

    expect(buildAckSystemPrompt(bot)).not.toContain(MEMORY_PROMPT_HEADER);
    expect(buildAckSystemPrompt(bot, [{ content: 'Likes tea' }])).toContain(`${MEMORY_PROMPT_HEADER}\n- Likes tea`);
    expect(buildTaskPrompt(bot, 'Hello')).toContain('Task:\nHello');
    expect(buildTaskPrompt(bot, 'Hello', [{ content: 'Likes tea' }])).toContain('Likes tea');
    expect(buildTaskPrompt(bot, 'Hello')).toContain('MUST include bot_id: "bot-1"');
    expect(buildTaskPrompt(bot, 'Hello')).not.toContain('Workspace:');
    expect(buildTaskPrompt({ ...bot, workspace: '/tmp/project' }, 'Hello')).toContain('Workspace: /tmp/project');
  });
});
