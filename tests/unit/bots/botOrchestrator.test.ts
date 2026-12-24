/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import { BUILTIN_BROWSER_MCP_NAME, BUILTIN_PERSONAL_MCP_NAME } from '@/common/config/constants';
import type { IMcpServer, IProvider, TProviderWithModel } from '@/common/config/storage';
import type { Assistant } from '@/common/types/agent/assistantTypes';
import type { BotStatus } from '@/common/types/bot';
import { createBotManager, type BotManager } from '@process/services/bots/botManager';
import {
  BOT_ACK_FALLBACK,
  createBotOrchestrator,
  extractAssistantText,
  extractCompletionText,
  extractTaskErrorMessage,
  resolveProviderModel,
  selectDefaultAssistant,
  type BotBackendClient,
  type BotConversationMessage,
  type BotConversationSnapshot,
  type BotOrchestrator,
  type BotOrchestratorOptions,
  type ChatCompletionClient,
  type ChatCompletionRequest,
} from '@process/services/bots/botOrchestrator';
import { initSchema } from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const createProvider = (overrides: Partial<IProvider> = {}): IProvider => ({
  id: 'provider-1',
  platform: 'openai',
  name: 'OpenAI',
  base_url: 'https://api.openai.com/v1',
  api_key: 'test-key',
  models: ['gpt-4o', 'gpt-4o-mini', 'text-embedding-3-small'],
  enabled: true,
  ...overrides,
});

const createAssistant = (overrides: Partial<Assistant> = {}): Assistant => ({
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
  ...overrides,
});

const createBackendMocks = (params: {
  providers: IProvider[];
  assistants: Assistant[];
  savedAssistantId?: string;
  mcpServers?: IMcpServer[];
}) => {
  const listProviders = vi.fn(async (): Promise<IProvider[]> => params.providers);
  const listAssistants = vi.fn(async (): Promise<Assistant[]> => params.assistants);
  const getClientSetting = vi.fn(async (_key: string): Promise<unknown> => params.savedAssistantId);
  const listMcpServers = vi.fn(async (): Promise<IMcpServer[]> => params.mcpServers ?? []);
  const createConversation = vi.fn(
    async (_body: Record<string, unknown>): Promise<{ id?: unknown }> => ({
      id: 'conversation-1',
    })
  );
  const sendConversationMessage = vi.fn(async (_conversationId: string, _content: string): Promise<void> => {});
  const getConversation = vi.fn(
    async (_conversationId: string): Promise<BotConversationSnapshot | null | undefined> => ({
      status: 'finished',
      runtime: { state: 'idle', is_processing: false },
    })
  );
  const getConversationMessages = vi.fn(
    async (_conversationId: string): Promise<unknown> => ({
      items: [
        { type: 'text', position: 'right', content: { content: 'task' } },
        { type: 'text', position: 'left', content: { content: 'Task result' } },
      ],
    })
  );

  const backend: BotBackendClient = {
    listProviders,
    listAssistants,
    getClientSetting,
    listMcpServers,
    createConversation,
    sendConversationMessage,
    getConversation,
    getConversationMessages,
  };

  return {
    backend,
    listProviders,
    listAssistants,
    getClientSetting,
    listMcpServers,
    createConversation,
    sendConversationMessage,
    getConversation,
    getConversationMessages,
  };
};

const drivers: TestSqliteDriver[] = [];

const createHarness = (
  options: {
    providers?: IProvider[];
    assistants?: Assistant[];
    savedAssistantId?: string;
    mcpServers?: IMcpServer[];
    ackText?: string;
    ackError?: Error;
    orchestratorOptions?: BotOrchestratorOptions;
  } = {}
): {
  manager: BotManager;
  backendMocks: ReturnType<typeof createBackendMocks>;
  createCompletionClient: ReturnType<typeof vi.fn>;
  createChatCompletion: ReturnType<typeof vi.fn>;
  orchestrator: BotOrchestrator;
} => {
  const driver = new TestSqliteDriver();
  drivers.push(driver);
  initSchema(driver);
  const manager = createBotManager(driver);
  const backendMocks = createBackendMocks({
    providers: options.providers ?? [createProvider()],
    assistants: options.assistants ?? [createAssistant()],
    savedAssistantId: options.savedAssistantId,
    mcpServers: options.mcpServers,
  });
  const createChatCompletion = vi.fn(async (_params: ChatCompletionRequest): Promise<unknown> => {
    if (options.ackError) throw options.ackError;
    return { choices: [{ message: { content: options.ackText ?? 'On it!' } }] };
  });
  const createCompletionClient = vi.fn(
    async (_provider: TProviderWithModel): Promise<ChatCompletionClient> => ({
      createChatCompletion,
    })
  );
  const orchestrator = createBotOrchestrator(manager, {
    backend: backendMocks.backend,
    options: {
      pollIntervalMs: 1,
      pollTimeoutMs: 500,
      doneIdleDelayMs: 0,
      createCompletionClient,
      ...options.orchestratorOptions,
    },
  });
  return { manager, backendMocks, createCompletionClient, createChatCompletion, orchestrator };
};

afterEach(() => {
  vi.restoreAllMocks();
  while (drivers.length > 0) {
    drivers.pop()?.close();
  }
});

describe('botOrchestrator', () => {
  it('acks, creates a child conversation, persists results, and returns before the task finishes', async () => {
    const { manager, backendMocks, createCompletionClient, createChatCompletion, orchestrator } = createHarness();
    const statusEvents: Array<{ botId: string; status: BotStatus }> = [];
    vi.spyOn(ipcBridge.bots.statusChanged, 'emit').mockImplementation((event) => {
      statusEvents.push(event);
    });
    const messagesChanged = vi.spyOn(ipcBridge.bots.messagesChanged, 'emit').mockImplementation(() => {});

    const bot = manager.create({
      name: 'Researcher',
      emoji: '🔍',
      goal: 'Find reliable facts',
      model_id: 'gpt-4o',
    });

    let releaseConversation!: () => void;
    const conversationGate = new Promise<void>((resolve) => {
      releaseConversation = resolve;
    });
    backendMocks.getConversation.mockImplementation(async () => {
      await conversationGate;
      return { status: 'finished', runtime: { state: 'idle', is_processing: false } };
    });

    const result = await orchestrator.sendMessage({ botId: bot.id, content: 'Find the answer' });

    expect(result.taskId).toBe('conversation-1');
    expect(result.ackMessageId).toBeTruthy();

    await vi.waitFor(() => {
      expect(backendMocks.sendConversationMessage).toHaveBeenCalledTimes(1);
    });

    expect(manager.getTasks({ botId: bot.id })).toEqual([
      expect.objectContaining({
        id: 'conversation-1',
        bot_id: bot.id,
        title: 'Find the answer',
        status: 'running',
      }),
    ]);
    expect(manager.getMessages({ botId: bot.id })).toHaveLength(2);
    expect(statusEvents.map((event) => event.status)).toEqual(['thinking', 'working']);

    expect(createChatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o',
        messages: [
          expect.objectContaining({ role: 'system', content: expect.stringContaining('Find reliable facts') }),
          { role: 'user', content: 'Find the answer' },
        ],
      })
    );
    const providerArg = createCompletionClient.mock.calls[0]?.[0];
    expect(providerArg).toMatchObject({ id: 'provider-1', use_model: 'gpt-4o' });
    expect(providerArg).not.toHaveProperty('models');

    expect(backendMocks.createConversation).toHaveBeenCalledWith({
      name: 'Find the answer',
      assistant: {
        id: 'assistant-aionrs',
        conversation_overrides: { model: 'gpt-4o' },
      },
      extra: { workspace: '', custom_workspace: false },
      model: { provider_id: 'provider-1', model: 'gpt-4o' },
    });
    expect(backendMocks.sendConversationMessage).toHaveBeenCalledWith(
      'conversation-1',
      expect.stringContaining('Find the answer')
    );
    expect(backendMocks.sendConversationMessage.mock.calls[0]?.[1]).toContain('Find reliable facts');

    releaseConversation();

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('done');
    });
    await vi.waitFor(() => {
      expect(manager.list().find((item) => item.id === bot.id)?.status).toBe('idle');
    });

    const messages = manager.getMessages({ botId: bot.id });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ role: 'user', content: 'Find the answer' });
    expect(messages[1]).toMatchObject({ id: result.ackMessageId, role: 'bot', content: 'On it!' });
    expect(messages[2]).toMatchObject({
      role: 'bot',
      content: 'Task result',
      task_id: 'conversation-1',
    });
    expect(manager.list().find((item) => item.id === bot.id)?.last_message_at).toBeTypeOf('number');
    expect(messagesChanged).toHaveBeenCalledWith({ botId: bot.id });
    expect(statusEvents.map((event) => event.status)).toEqual(['thinking', 'working', 'done', 'idle']);
  });

  it('passes enabled builtin MCP servers and the bot workspace into the child conversation', async () => {
    const browserServer: IMcpServer = {
      id: 'browser-id',
      name: BUILTIN_BROWSER_MCP_NAME,
      enabled: true,
      builtin: true,
      transport: { type: 'stdio', command: 'node', args: ['/mock/builtin-mcp-browser.js'] },
      created_at: 1,
      updated_at: 1,
      original_json: '{}',
    };
    const personalServer: IMcpServer = {
      id: 'personal-id',
      name: BUILTIN_PERSONAL_MCP_NAME,
      enabled: true,
      builtin: true,
      transport: { type: 'stdio', command: 'node', args: ['/mock/builtin-mcp-personal.js'] },
      created_at: 1,
      updated_at: 1,
      original_json: '{}',
    };
    const disabledBuiltin: IMcpServer = {
      id: 'disabled-id',
      name: 'disabled-builtin',
      enabled: false,
      builtin: true,
      transport: { type: 'stdio', command: 'node', args: ['/mock/disabled.js'] },
      created_at: 1,
      updated_at: 1,
      original_json: '{}',
    };
    const userServer: IMcpServer = {
      id: 'user-id',
      name: 'user-server',
      enabled: true,
      builtin: false,
      transport: { type: 'stdio', command: 'node', args: ['/mock/user.js'] },
      created_at: 1,
      updated_at: 1,
      original_json: '{}',
    };
    const { manager, backendMocks, orchestrator } = createHarness({
      mcpServers: [browserServer, personalServer, disabledBuiltin, userServer],
    });
    const bot = manager.create({
      name: 'Coder',
      emoji: '💻',
      goal: 'Write code',
      workspace: '/tmp/bot-workspace',
    });

    await orchestrator.sendMessage({ botId: bot.id, content: 'Fix the bug' });

    expect(backendMocks.createConversation).toHaveBeenCalledWith({
      name: 'Fix the bug',
      assistant: {
        id: 'assistant-aionrs',
        conversation_overrides: {
          model: 'gpt-4o',
          mcp_ids: ['browser-id', 'personal-id'],
        },
      },
      extra: {
        workspace: '/tmp/bot-workspace',
        custom_workspace: true,
        selected_session_mcp_servers: [
          { id: 'browser-id', name: BUILTIN_BROWSER_MCP_NAME, transport: browserServer.transport },
          { id: 'personal-id', name: BUILTIN_PERSONAL_MCP_NAME, transport: personalServer.transport },
        ],
      },
      model: { provider_id: 'provider-1', model: 'gpt-4o' },
    });

    await vi.waitFor(() => {
      expect(backendMocks.sendConversationMessage).toHaveBeenCalledTimes(1);
    });
    expect(backendMocks.sendConversationMessage.mock.calls[0]?.[1]).toContain('Workspace: /tmp/bot-workspace');
  });

  it('falls back to a system acknowledgement when the ack model fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { manager, orchestrator } = createHarness({ ackError: new Error('ack unavailable') });
    const bot = manager.create({ name: 'Writer', emoji: '✍️', goal: 'Write clear copy' });

    const result = await orchestrator.sendMessage({ botId: bot.id, content: 'Draft a note' });

    expect(manager.getMessages({ botId: bot.id })[0]).toMatchObject({
      role: 'user',
      content: 'Draft a note',
    });
    expect(manager.getMessages({ botId: bot.id })[1]).toMatchObject({
      id: result.ackMessageId,
      role: 'system',
      content: BOT_ACK_FALLBACK,
    });

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('done');
    });
    expect(manager.getMessages({ botId: bot.id })[2]).toMatchObject({
      role: 'bot',
      content: 'Task result',
      task_id: result.taskId,
    });
  });

  it('records a failed task and blocks the bot when the child conversation cannot be created', async () => {
    const { manager, backendMocks, orchestrator } = createHarness();
    backendMocks.createConversation.mockRejectedValue(new Error('backend unavailable'));
    const bot = manager.create({ name: 'Scout', emoji: '🧭', goal: 'Plan work' });

    const result = await orchestrator.sendMessage({ botId: bot.id, content: 'Plan the release' });

    expect(result.ackMessageId).toBeTruthy();
    expect(result.taskId).toBeTruthy();
    expect(manager.getTasks({ botId: bot.id })).toEqual([
      expect.objectContaining({
        id: result.taskId,
        status: 'failed',
        title: 'Plan the release',
      }),
    ]);
    expect(manager.getMessages({ botId: bot.id }).at(-1)).toMatchObject({
      role: 'system',
      content: expect.stringContaining('Could not start task: backend unavailable'),
    });
    expect(manager.list().find((item) => item.id === bot.id)?.status).toBe('blocked');
    expect(backendMocks.sendConversationMessage).not.toHaveBeenCalled();
  });

  it('fails the task and blocks the bot when the child conversation reports an error tip', async () => {
    const { manager, backendMocks, orchestrator } = createHarness();
    backendMocks.getConversation.mockResolvedValue({
      status: 'finished',
      runtime: { state: 'idle', is_processing: false },
    });
    backendMocks.getConversationMessages.mockResolvedValue({
      items: [
        { type: 'text', position: 'right', content: { content: 'Do work' } },
        { type: 'tips', position: 'center', content: { type: 'error', content: 'Agent crashed' } },
      ],
    });
    const bot = manager.create({ name: 'Worker', emoji: '🛠️', goal: 'Work' });

    const result = await orchestrator.sendMessage({ botId: bot.id, content: 'Do work' });

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('failed');
    });
    expect(manager.getMessages({ botId: bot.id }).at(-1)).toMatchObject({
      role: 'system',
      content: 'Task failed: Agent crashed',
    });
    expect(manager.list().find((item) => item.id === bot.id)?.status).toBe('blocked');
    expect(result.taskId).toBe('conversation-1');
  });

  it('fails the task and blocks the bot when polling times out', async () => {
    const { manager, backendMocks, orchestrator } = createHarness({
      orchestratorOptions: { pollIntervalMs: 2, pollTimeoutMs: 15 },
    });
    backendMocks.getConversation.mockResolvedValue({
      status: 'running',
      runtime: { state: 'running', is_processing: true },
    });
    backendMocks.getConversationMessages.mockResolvedValue({ items: [] });
    const bot = manager.create({ name: 'Slow', emoji: '🐌', goal: 'Take time' });

    await orchestrator.sendMessage({ botId: bot.id, content: 'Wait forever' });

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('failed');
    });
    expect(manager.getMessages({ botId: bot.id }).at(-1)).toMatchObject({
      role: 'system',
      content: expect.stringMatching(/Task failed: The task timed out/),
    });
    expect(manager.list().find((item) => item.id === bot.id)?.status).toBe('blocked');
  });

  it('waits for the runtime to settle instead of trusting the stale conversation status', async () => {
    const { manager, backendMocks, orchestrator } = createHarness();
    backendMocks.getConversation
      .mockResolvedValueOnce({
        status: 'finished',
        runtime: { state: 'running', is_processing: true },
      })
      .mockResolvedValue({
        status: 'finished',
        runtime: { state: 'idle', is_processing: false },
      });
    backendMocks.getConversationMessages.mockResolvedValue({
      items: [{ type: 'text', position: 'left', content: { content: 'Finished result' } }],
    });
    const bot = manager.create({ name: 'Steady', emoji: '🧱', goal: 'Wait for completion' });

    await orchestrator.sendMessage({ botId: bot.id, content: 'Do the work' });

    await vi.waitFor(() => {
      expect(backendMocks.getConversation).toHaveBeenCalledTimes(2);
      expect(manager.getTasks({ botId: bot.id })[0]?.status).toBe('done');
    });
    expect(manager.getMessages({ botId: bot.id }).at(-1)).toMatchObject({
      role: 'bot',
      content: 'Finished result',
    });
  });

  it('serializes delegated tasks per bot while queuing later sends', async () => {
    const { manager, backendMocks, orchestrator } = createHarness();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let conversationCount = 0;
    backendMocks.createConversation.mockImplementation(async () => {
      conversationCount += 1;
      return { id: `conversation-${conversationCount}` };
    });
    backendMocks.getConversation.mockImplementation(async (conversationId: string) => {
      if (conversationId === 'conversation-1') {
        await firstGate;
      }
      return { status: 'finished', runtime: { state: 'idle', is_processing: false } };
    });
    backendMocks.getConversationMessages.mockImplementation(async (conversationId: string) => ({
      items: [
        {
          type: 'text',
          position: 'left',
          content: { content: conversationId === 'conversation-1' ? 'First result' : 'Second result' },
        },
      ],
    }));
    const bot = manager.create({ name: 'Queue', emoji: '📚', goal: 'Process work in order' });

    const first = await orchestrator.sendMessage({ botId: bot.id, content: 'First task' });
    await vi.waitFor(() => {
      expect(backendMocks.sendConversationMessage).toHaveBeenCalledWith(
        'conversation-1',
        expect.stringContaining('First task')
      );
    });

    const second = await orchestrator.sendMessage({ botId: bot.id, content: 'Second task' });

    expect(first.taskId).toBe('conversation-1');
    expect(second.taskId).toBe('conversation-2');
    expect(manager.getTasks({ botId: bot.id }).map((task) => [task.id, task.status])).toEqual([
      ['conversation-1', 'running'],
      ['conversation-2', 'queued'],
    ]);
    expect(backendMocks.sendConversationMessage).toHaveBeenCalledTimes(1);

    releaseFirst();

    await vi.waitFor(() => {
      expect(manager.getTasks({ botId: bot.id }).map((task) => task.status)).toEqual(['done', 'done']);
    });
    expect(backendMocks.sendConversationMessage).toHaveBeenNthCalledWith(
      2,
      'conversation-2',
      expect.stringContaining('Second task')
    );
    const botMessages = manager.getMessages({ botId: bot.id }).filter((message) => message.role === 'bot');
    expect(botMessages.map((message) => [message.content, message.task_id])).toEqual([
      ['On it!', undefined],
      ['On it!', undefined],
      ['First result', 'conversation-1'],
      ['Second result', 'conversation-2'],
    ]);
    await vi.waitFor(() => {
      expect(manager.list().find((item) => item.id === bot.id)?.status).toBe('idle');
    });
  });
});

describe('botOrchestrator helpers', () => {
  it('resolves provider models with bot overrides and enabled filtering', () => {
    const disabledProvider = createProvider({
      id: 'disabled-provider',
      enabled: false,
      models: ['preferred-model'],
    });
    const gptProvider = createProvider({
      id: 'provider-1',
      models: ['gpt-4o', 'disabled-model', 'text-embedding-3-small'],
      model_enabled: { 'disabled-model': false },
    });
    const claudeProvider = createProvider({
      id: 'provider-2',
      platform: 'anthropic',
      models: ['claude-3-5-sonnet'],
    });

    expect(resolveProviderModel([disabledProvider, gptProvider, claudeProvider])).toMatchObject({
      id: 'provider-1',
      use_model: 'gpt-4o',
    });
    expect(resolveProviderModel([disabledProvider, gptProvider, claudeProvider], 'claude-3-5-sonnet')).toMatchObject({
      id: 'provider-2',
      use_model: 'claude-3-5-sonnet',
    });
    expect(
      resolveProviderModel([disabledProvider, gptProvider, claudeProvider], 'provider-2:claude-3-5-sonnet')
    ).toMatchObject({
      id: 'provider-2',
      use_model: 'claude-3-5-sonnet',
    });
    expect(resolveProviderModel([disabledProvider, gptProvider], 'preferred-model')).toMatchObject({
      id: 'provider-1',
      use_model: 'gpt-4o',
    });
    expect(resolveProviderModel([], 'gpt-4o')).toBeNull();
  });

  it('selects the saved assistant or falls back to the default preference order', () => {
    const acpAssistant = createAssistant({
      id: 'assistant-acp',
      source: 'builtin',
      agent_id: 'codex',
      agent: { type: 'acp', source: 'builtin', acp_backend: 'codex' },
    });
    const generatedAionrs = createAssistant({
      id: 'assistant-aionrs',
      source: 'generated',
      agent: { type: 'aionrs', source: 'builtin' },
    });
    const disabledAionrs = createAssistant({
      id: 'assistant-disabled',
      enabled: false,
      agent: { type: 'aionrs', source: 'builtin' },
    });

    expect(selectDefaultAssistant([acpAssistant, generatedAionrs, disabledAionrs])).toBe(generatedAionrs);
    expect(selectDefaultAssistant([acpAssistant, generatedAionrs], 'custom:assistant-acp')).toBe(acpAssistant);
    expect(selectDefaultAssistant([acpAssistant, generatedAionrs], 'assistant-disabled')).toBe(generatedAionrs);
    expect(selectDefaultAssistant([disabledAionrs])).toBeNull();
  });

  it('extracts assistant text, error tips, and completion text from backend payloads', () => {
    const messages: BotConversationMessage[] = [
      { type: 'text', position: 'right', content: { content: 'Question' } },
      { type: 'text', position: 'left', content: JSON.stringify({ content: 'Partial' }) },
      { type: 'text', position: 'left', content: { content: 'Final **markdown**' } },
      { type: 'text', position: 'center', content: { content: 'Hidden center' } },
      { type: 'tips', position: 'center', content: JSON.stringify({ type: 'info', content: 'Progress' }) },
    ];

    expect(extractAssistantText(messages)).toBe('Final **markdown**');
    expect(extractTaskErrorMessage(messages)).toBeNull();
    expect(
      extractTaskErrorMessage([
        ...messages,
        { type: 'tips', position: 'center', content: { type: 'error', content: 'Agent failed' } },
      ])
    ).toBe('Agent failed');
    expect(
      extractCompletionText({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'Hello ' },
                { type: 'text', text: 'there' },
              ],
            },
          },
        ],
      })
    ).toBe('Hello there');
    expect(extractCompletionText({ choices: [] })).toBe('');
  });
});
