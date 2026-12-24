/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBotManager } from '@process/services/bots/botManager';
import {
  buildMemoryExtractionPrompt,
  createBotMemoryManager,
  parseMemoryExtraction,
  MEMORY_DEDUPE_SIMILARITY_THRESHOLD,
  type BotMemoryManager,
  type EmbedFn,
} from '@process/services/bots/memoryService';
import { initSchema } from '@process/services/database/schema';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const vectorFor = (text: string): Float32Array => {
  const lower = text.toLowerCase();
  if (lower.includes('tea')) return new Float32Array([1, 0, 0]);
  if (lower.includes('rust')) return new Float32Array([0.6, 0.8, 0]);
  if (lower.includes('jazz')) return new Float32Array([0.1, 0, 0.995]);
  if (lower.includes('coffee')) return new Float32Array([0, 1, 0]);
  if (lower.includes('friday')) return new Float32Array([0.5, 0.5, 0.7]);
  if (lower.includes('pr')) return new Float32Array([0, 0, 1]);
  return new Float32Array([0, 1, 0]);
};

describe('memoryService', () => {
  let driver: TestSqliteDriver;
  let manager: BotMemoryManager;
  let botId: string;
  let currentTime: number;
  let failEmbedding: boolean;
  let baseEmbed: EmbedFn;

  beforeEach(() => {
    driver = new TestSqliteDriver();
    initSchema(driver);
    const botManager = createBotManager(driver);
    botId = botManager.create({ name: 'Researcher', emoji: '🔍', goal: 'Keep context' }).id;
    currentTime = 1_000;
    failEmbedding = false;
    baseEmbed = async (text) => vectorFor(text);
    manager = createBotMemoryManager({
      db: driver,
      embed: async (text) => {
        if (failEmbedding) {
          throw new Error('embedding offline');
        }
        return await baseEmbed(text);
      },
      now: () => currentTime,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    driver.close();
  });

  it('inserts memories and dedupes by cosine similarity >= 0.92', async () => {
    currentTime = 1_000;
    const first = await manager.rememberMemory(botId, {
      kind: 'fact',
      content: 'User likes green tea',
      sourceMessageId: 'msg-1',
    });
    expect(first).toMatchObject({
      bot_id: botId,
      kind: 'fact',
      content: 'User likes green tea',
      source_message_id: 'msg-1',
      created_at: 1_000,
      updated_at: 1_000,
    });
    expect(manager.countMemories(botId)).toBe(1);

    currentTime = 2_000;
    const duplicate = await manager.rememberMemory(botId, {
      kind: 'preference',
      content: 'User prefers green tea',
    });
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.content).toBe('User prefers green tea');
    expect(duplicate.kind).toBe('fact');
    expect(duplicate.created_at).toBe(1_000);
    expect(duplicate.updated_at).toBe(2_000);
    expect(duplicate.source_message_id).toBe('msg-1');
    expect(manager.countMemories(botId)).toBe(1);

    currentTime = 3_000;
    const distinct = await manager.rememberMemory(botId, { kind: 'fact', content: 'User likes rust' });
    expect(distinct.id).not.toBe(first.id);
    expect(manager.countMemories(botId)).toBe(2);
    expect(MEMORY_DEDUPE_SIMILARITY_THRESHOLD).toBe(0.92);

    const stored = driver.prepare('SELECT embedding FROM bot_memories WHERE id = ?').get(first.id) as {
      embedding: Uint8Array | null;
    };
    expect(stored.embedding).toBeInstanceOf(Uint8Array);
    expect(stored.embedding?.byteLength).toBe(12);
  });

  it('stores memory without embedding when embedding fails', async () => {
    failEmbedding = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stored = await manager.rememberMemory(botId, { kind: 'fact', content: 'User owns a cat named Mochi' });
    expect(stored.content).toBe('User owns a cat named Mochi');
    expect(warn).toHaveBeenCalled();
    const row = driver.prepare('SELECT embedding FROM bot_memories WHERE id = ?').get(stored.id) as {
      embedding: Uint8Array | null;
    };
    expect(row.embedding).toBeNull();
  });

  it('recalls top-k hits ordered by semantic score with minScore cutoff', async () => {
    await manager.rememberMemory(botId, { kind: 'fact', content: 'User likes green tea' });
    await manager.rememberMemory(botId, { kind: 'fact', content: 'User likes rust' });
    await manager.rememberMemory(botId, { kind: 'fact', content: 'User likes jazz' });
    currentTime = 2_000;
    await manager.rememberMemory(botId, { kind: 'fact', content: 'User is a pilot' });

    const hits = await manager.recallMemories(botId, 'green tea');
    expect(hits.map((hit) => hit.content)).toEqual(['User likes green tea', 'User likes rust']);
    expect(hits[0].score).toBeCloseTo(1, 5);
    expect(hits[1].score).toBeCloseTo(0.6, 5);
    expect(hits.every((hit) => hit.score >= 0.25)).toBe(true);

    const topOne = await manager.recallMemories(botId, 'green tea', { topK: 1 });
    expect(topOne).toHaveLength(1);
    expect(topOne[0].content).toBe('User likes green tea');

    const stricter = await manager.recallMemories(botId, 'green tea', { minScore: 0.7 });
    expect(stricter.map((hit) => hit.content)).toEqual(['User likes green tea']);

    const lowThreshold = await manager.recallMemories(botId, 'green tea', { minScore: 0.05 });
    expect(lowThreshold.map((hit) => hit.content)).toEqual([
      'User likes green tea',
      'User likes rust',
      'User likes jazz',
    ]);
  });

  it('falls back to keyword substring scoring for rows with NULL embeddings', async () => {
    failEmbedding = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cat = await manager.rememberMemory(botId, { kind: 'fact', content: 'User owns a cat named Mochi' });
    await manager.rememberMemory(botId, { kind: 'fact', content: 'User drinks oolong' });

    failEmbedding = false;
    const keywordHits = await manager.recallMemories(botId, 'mochi cat');
    expect(keywordHits).toHaveLength(1);
    expect(keywordHits[0]).toMatchObject({
      id: cat.id,
      content: 'User owns a cat named Mochi',
      kind: 'fact',
    });
    expect(keywordHits[0].score).toBeGreaterThanOrEqual(0.3);

    const noMatch = await manager.recallMemories(botId, 'kubernetes deployment');
    expect(noMatch).toEqual([]);

    // Keyword fallback still works when the query embedding itself fails.
    failEmbedding = true;
    const queryFailureHits = await manager.recallMemories(botId, 'mochi');
    expect(queryFailureHits.map((hit) => hit.id)).toEqual([cat.id]);
    expect(warn).toHaveBeenCalled();
  });

  it('updates memory content (re-embedding), kind, and supports delete/count/list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    currentTime = 1_000;
    const first = await manager.rememberMemory(botId, { kind: 'fact', content: 'User likes green tea' });
    currentTime = 2_000;
    const second = await manager.rememberMemory(botId, { kind: 'decision', content: 'User ships on Fridays' });
    currentTime = 3_000;
    const third = await manager.rememberMemory(botId, { kind: 'worklog', content: 'User reviewed the PR' });

    expect(manager.countMemories(botId)).toBe(3);
    expect(manager.listMemories(botId).map((memory) => memory.id)).toEqual([third.id, second.id, first.id]);
    expect(manager.listMemories(botId, { limit: 2, offset: 1 }).map((memory) => memory.id)).toEqual([
      second.id,
      first.id,
    ]);

    currentTime = 4_000;
    const updated = await manager.updateMemory(first.id, { content: 'User likes coffee', kind: 'preference' });
    expect(updated).toMatchObject({
      id: first.id,
      kind: 'preference',
      content: 'User likes coffee',
      created_at: 1_000,
      updated_at: 4_000,
    });

    const coffeeHits = await manager.recallMemories(botId, 'coffee');
    expect(coffeeHits[0]).toMatchObject({ id: first.id, content: 'User likes coffee' });
    const staleHits = await manager.recallMemories(botId, 'green tea');
    expect(staleHits.some((hit) => hit.id === first.id)).toBe(false);

    await expect(manager.updateMemory('missing', { content: 'x' })).rejects.toThrow('Memory not found: missing');
    await expect(manager.updateMemory(first.id, { kind: 'bogus' as never })).rejects.toThrow('Invalid memory kind');

    expect(manager.deleteMemory(second.id)).toBe(true);
    expect(manager.deleteMemory(second.id)).toBe(false);
    expect(manager.countMemories(botId)).toBe(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it('ensureEmbedded backfills NULL embeddings in batches', async () => {
    failEmbedding = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        manager.rememberMemory(botId, { kind: 'fact', content: `User fact number ${index} about tea` })
      )
    );
    const missingBefore = driver
      .prepare('SELECT COUNT(*) AS count FROM bot_memories WHERE bot_id = ? AND embedding IS NULL')
      .get(botId) as { count: number };
    expect(Number(missingBefore.count)).toBe(20);

    failEmbedding = false;
    baseEmbed = async () => new Float32Array([1, 0, 0]);
    const embedded = await manager.ensureEmbedded(botId);
    expect(embedded).toBe(20);
    const missingAfter = driver
      .prepare('SELECT COUNT(*) AS count FROM bot_memories WHERE bot_id = ? AND embedding IS NULL')
      .get(botId) as { count: number };
    expect(Number(missingAfter.count)).toBe(0);
    expect(await manager.ensureEmbedded(botId)).toBe(0);

    const hits = await manager.recallMemories(botId, 'tea', { topK: 3 });
    expect(hits).toHaveLength(3);
    expect(hits.every((hit) => hit.score >= 0.99)).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('accepts a bare SQLite driver and validates inputs', async () => {
    const bare = createBotMemoryManager(driver);
    expect(typeof bare.rememberMemory).toBe('function');
    await expect(manager.rememberMemory(botId, { kind: 'nope' as never, content: 'User likes tea' })).rejects.toThrow(
      'Invalid memory kind'
    );
    await expect(manager.rememberMemory(botId, { kind: 'fact', content: '   ' })).rejects.toThrow(
      'Memory content cannot be empty.'
    );
  });
});

describe('memory extraction helpers', () => {
  it('builds a strict JSON prompt containing the bot name and transcript', () => {
    const prompt = buildMemoryExtractionPrompt('Scout', [
      { role: 'user', content: 'I prefer dark mode and use Neovim.' },
      { role: 'bot', content: 'Got it, I will remember that.' },
      { role: 'user', content: '   ' },
    ]);
    expect(prompt).toContain('Scout');
    expect(prompt).toContain('User: I prefer dark mode and use Neovim.');
    expect(prompt).toContain('Assistant: Got it, I will remember that.');
    expect(prompt).toContain('"fact", "preference", "decision", "worklog"');
    expect(prompt).toContain('ONLY a valid JSON array');
    expect(prompt).not.toContain('(no recent turns)');

    const emptyPrompt = buildMemoryExtractionPrompt('', []);
    expect(emptyPrompt).toContain('the assistant');
    expect(emptyPrompt).toContain('(no recent turns)');
  });

  it('parses valid, fenced, and prose-wrapped JSON arrays', () => {
    const valid = '[{"kind":"fact","content":"User prefers dark mode"}]';
    expect(parseMemoryExtraction(valid)).toEqual([{ kind: 'fact', content: 'User prefers dark mode' }]);

    const fenced = '```json\n[{"kind":"preference","content":"User drinks oat milk"}]\n```';
    expect(parseMemoryExtraction(fenced)).toEqual([{ kind: 'preference', content: 'User drinks oat milk' }]);

    const wrapped = 'Here are the memories:\n```\n[{"kind":"decision","content":"User chose React"}]\n```\nThanks!';
    expect(parseMemoryExtraction(wrapped)).toEqual([{ kind: 'decision', content: 'User chose React' }]);

    const trailing =
      'Sure: [{"kind":"worklog","content":"User fixed [brackets] and escaped \\"quotes\\""}] trailing text [oops]';
    expect(parseMemoryExtraction(trailing)).toEqual([
      { kind: 'worklog', content: 'User fixed [brackets] and escaped "quotes"' },
    ]);
  });

  it('returns [] for garbage and validates kinds, length, and item caps', () => {
    expect(parseMemoryExtraction('')).toEqual([]);
    expect(parseMemoryExtraction('sorry, I cannot help with that')).toEqual([]);
    expect(parseMemoryExtraction('[{"kind":"fact","content":')).toEqual([]);
    expect(parseMemoryExtraction('{"kind":"fact","content":"not an array"}')).toEqual([]);
    expect(
      parseMemoryExtraction(
        JSON.stringify([
          { kind: 'fact', content: 'User likes tea' },
          { kind: 'memo', content: 'User likes coffee' },
          { kind: 'FACT', content: '  User prefers uppercase kinds  ' },
          { kind: 'decision', content: '' },
          { kind: 'fact', content: 123 },
          null,
        ])
      )
    ).toEqual([
      { kind: 'fact', content: 'User likes tea' },
      { kind: 'fact', content: 'User prefers uppercase kinds' },
    ]);

    const longContent = 'a'.repeat(700);
    const [capped] = parseMemoryExtraction(JSON.stringify([{ kind: 'fact', content: longContent }]));
    expect(capped.content).toHaveLength(500);

    const many = Array.from({ length: 12 }, (_, index) => ({
      kind: 'fact',
      content: `User fact ${index}`,
    }));
    expect(parseMemoryExtraction(JSON.stringify(many))).toHaveLength(8);
    expect(
      parseMemoryExtraction(
        JSON.stringify([
          { kind: 'fact', content: 'User likes tea' },
          { kind: 'fact', content: 'user likes tea' },
        ])
      )
    ).toHaveLength(1);
  });
});
