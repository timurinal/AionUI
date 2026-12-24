/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { Buffer } from 'node:buffer';
import { uuid } from '@/common/utils';
import type { ISqliteDriver } from '@process/services/database/drivers/ISqliteDriver';
import { cosineSimilarity, embedText, getEmbeddingConfig } from './embeddingClient';

/** Allowed kinds for a persisted bot memory. */
export type BotMemoryKind = 'fact' | 'preference' | 'decision' | 'worklog';

/** All supported memory kinds in declaration order. */
export const BOT_MEMORY_KINDS: readonly BotMemoryKind[] = ['fact', 'preference', 'decision', 'worklog'];

/** Minimum cosine similarity for two memories to be treated as duplicates. */
export const MEMORY_DEDUPE_SIMILARITY_THRESHOLD = 0.92;
/** Default number of memories returned by recall. */
export const DEFAULT_RECALL_TOP_K = 8;
/** Default minimum score for a recall hit. */
export const DEFAULT_RECALL_MIN_SCORE = 0.25;
/** Keyword fallback hits start at this score floor. */
export const KEYWORD_FALLBACK_SCORE = 0.3;
/** Number of NULL-embedding rows processed per backfill chunk. */
export const EMBEDDING_BACKFILL_BATCH_SIZE = 16;
/** Maximum number of items returned by memory extraction parsing. */
export const MAX_MEMORY_EXTRACTION_ITEMS = 8;
/** Maximum stored content length for extracted memories. */
export const MAX_MEMORY_CONTENT_LENGTH = 500;

const KEYWORD_FALLBACK_RANGE = 0.2;

/** A persisted bot memory (without raw embedding bytes). */
export type BotMemory = {
  id: string;
  bot_id: string;
  kind: BotMemoryKind;
  content: string;
  source_message_id?: string;
  created_at: number;
  updated_at: number;
};

/** A single memory search result. */
export type MemoryHit = {
  id: string;
  kind: BotMemoryKind;
  content: string;
  score: number;
  updated_at: number;
};

export type RememberMemoryParams = {
  kind: BotMemoryKind;
  content: string;
  sourceMessageId?: string;
};

export type RecallMemoriesOptions = {
  topK?: number;
  minScore?: number;
};

export type ListMemoriesOptions = {
  limit?: number;
  offset?: number;
};

export type UpdateMemoryParams = {
  content?: string;
  kind?: BotMemoryKind;
};

/** Injectable embedding function for dependency injection in tests. */
export type EmbedFn = (text: string) => Promise<Float32Array>;

export type BotMemoryManagerDeps = {
  db: ISqliteDriver;
  embed?: EmbedFn;
  now?: () => number;
};

export type BotMemoryManager = {
  rememberMemory: (botId: string, params: RememberMemoryParams) => Promise<BotMemory>;
  recallMemories: (botId: string, query: string, options?: RecallMemoriesOptions) => Promise<MemoryHit[]>;
  listMemories: (botId: string, options?: ListMemoriesOptions) => BotMemory[];
  deleteMemory: (id: string) => boolean;
  updateMemory: (id: string, params: UpdateMemoryParams) => Promise<BotMemory>;
  countMemories: (botId: string) => number;
  ensureEmbedded: (botId: string) => Promise<number>;
};

type BotMemoryRow = {
  id: string;
  bot_id: string;
  kind: string;
  content: string;
  embedding: Uint8Array | null;
  source_message_id: string | null;
  created_at: number;
  updated_at: number;
};

type MemoryEmbeddingRow = Pick<BotMemoryRow, 'id' | 'content'>;

/**
 * Check whether a string is a valid memory kind.
 */
export function isBotMemoryKind(value: string): value is BotMemoryKind {
  return (BOT_MEMORY_KINDS as readonly string[]).includes(value);
}

function assertMemoryKind(kind: string): asserts kind is BotMemoryKind {
  if (!isBotMemoryKind(kind)) {
    throw new Error(`Invalid memory kind: ${kind}`);
  }
}

const normalizeContent = (content: string): string => {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('Memory content cannot be empty.');
  }
  return trimmed;
};

const formatUnknownError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const rowToMemory = (row: BotMemoryRow): BotMemory => ({
  id: row.id,
  bot_id: row.bot_id,
  kind: row.kind as BotMemoryKind,
  content: row.content,
  ...(row.source_message_id !== null ? { source_message_id: row.source_message_id } : {}),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** Encode a Float32Array as little-endian BLOB bytes. */
const encodeEmbedding = (vector: Float32Array): Buffer => {
  const buffer = Buffer.allocUnsafe(vector.length * 4);
  for (let index = 0; index < vector.length; index += 1) {
    buffer.writeFloatLE(vector[index], index * 4);
  }
  return buffer;
};

/** Decode little-endian Float32 BLOB bytes into a Float32Array. */
const decodeEmbedding = (blob: Uint8Array | null): Float32Array | null => {
  if (!blob || blob.byteLength < 4) {
    return null;
  }
  const length = Math.floor(blob.byteLength / 4);
  const view = new DataView(blob.buffer, blob.byteOffset, length * 4);
  const vector = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    vector[index] = view.getFloat32(index * 4, true);
  }
  return vector;
};

const tokenizeQuery = (query: string): string[] => {
  const tokens = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2);
  return Array.from(new Set(tokens));
};

const keywordMatchScore = (queryLower: string, tokens: string[], content: string): number => {
  if (!queryLower) {
    return 0;
  }
  const contentLower = content.toLowerCase();
  if (tokens.length === 0) {
    return contentLower.includes(queryLower) ? KEYWORD_FALLBACK_SCORE + KEYWORD_FALLBACK_RANGE : 0;
  }
  const matched = tokens.filter((token) => contentLower.includes(token)).length;
  if (matched === 0) {
    return 0;
  }
  return KEYWORD_FALLBACK_SCORE + KEYWORD_FALLBACK_RANGE * (matched / tokens.length);
};

const defaultEmbedder: EmbedFn = async (text) => {
  const config = await getEmbeddingConfig();
  return await embedText(config, text);
};

const isSqliteDriver = (value: BotMemoryManagerDeps | ISqliteDriver): value is ISqliteDriver =>
  typeof (value as ISqliteDriver).prepare === 'function';

/**
 * Create a bot memory manager over an open SQLite driver.
 * Accepts either an ISqliteDriver directly or a deps object with an optional
 * injectable embedder/clock (used by tests).
 */
export function createBotMemoryManager(input: BotMemoryManagerDeps | ISqliteDriver): BotMemoryManager {
  const deps: BotMemoryManagerDeps = isSqliteDriver(input) ? { db: input } : input;
  const { db } = deps;
  const embed = deps.embed ?? defaultEmbedder;
  const now = deps.now ?? ((): number => Date.now());

  const tryEmbed = async (text: string): Promise<Float32Array | null> => {
    try {
      const vector = await embed(text);
      if (!vector || vector.length === 0) {
        console.warn('[bot-memory] Embedding returned an empty vector; storing without embedding.');
        return null;
      }
      return vector;
    } catch (error) {
      console.warn('[bot-memory] Embedding failed; continuing without embedding:', formatUnknownError(error));
      return null;
    }
  };

  const getRowById = (id: string): BotMemoryRow | undefined =>
    db.prepare('SELECT * FROM bot_memories WHERE id = ?').get(id) as BotMemoryRow | undefined;

  const rememberMemory: BotMemoryManager['rememberMemory'] = async (botId, params) => {
    assertMemoryKind(params.kind);
    const content = normalizeContent(params.content);
    const embedding = await tryEmbed(content);
    const timestamp = now();

    if (embedding) {
      const rows = db
        .prepare('SELECT * FROM bot_memories WHERE bot_id = ? AND embedding IS NOT NULL')
        .all(botId) as BotMemoryRow[];
      let bestMatch: { row: BotMemoryRow; score: number } | null = null;
      for (const row of rows) {
        const existing = decodeEmbedding(row.embedding);
        if (!existing) continue;
        const score = cosineSimilarity(embedding, existing);
        if (score >= MEMORY_DEDUPE_SIMILARITY_THRESHOLD && (!bestMatch || score > bestMatch.score)) {
          bestMatch = { row, score };
        }
      }
      if (bestMatch) {
        db.prepare('UPDATE bot_memories SET content = ?, embedding = ?, updated_at = ? WHERE id = ?').run(
          content,
          encodeEmbedding(embedding),
          timestamp,
          bestMatch.row.id
        );
        const updated = getRowById(bestMatch.row.id);
        if (updated) {
          return rowToMemory(updated);
        }
      }
    }

    const id = uuid(36);
    db.prepare(
      `INSERT INTO bot_memories
        (id, bot_id, kind, content, embedding, source_message_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      botId,
      params.kind,
      content,
      embedding ? encodeEmbedding(embedding) : null,
      params.sourceMessageId ?? null,
      timestamp,
      timestamp
    );
    const inserted = getRowById(id);
    if (!inserted) {
      throw new Error(`Failed to load memory after insert: ${id}`);
    }
    return rowToMemory(inserted);
  };

  const recallMemories: BotMemoryManager['recallMemories'] = async (botId, query, options = {}) => {
    const topK = options.topK ?? DEFAULT_RECALL_TOP_K;
    const minScore = options.minScore ?? DEFAULT_RECALL_MIN_SCORE;
    if (!Number.isFinite(topK) || topK <= 0) {
      return [];
    }
    const rows = db.prepare('SELECT * FROM bot_memories WHERE bot_id = ?').all(botId) as BotMemoryRow[];
    if (rows.length === 0) {
      return [];
    }

    const trimmedQuery = query.trim();
    const queryLower = trimmedQuery.toLowerCase();
    const queryTokens = tokenizeQuery(trimmedQuery);
    const queryEmbedding = trimmedQuery ? await tryEmbed(trimmedQuery) : null;
    const hits: MemoryHit[] = [];

    for (const row of rows) {
      const embedding = decodeEmbedding(row.embedding);
      let score: number;
      if (embedding) {
        if (!queryEmbedding) continue;
        score = cosineSimilarity(queryEmbedding, embedding);
      } else {
        score = keywordMatchScore(queryLower, queryTokens, row.content);
      }
      if (score < minScore) continue;
      hits.push({
        id: row.id,
        kind: row.kind as BotMemoryKind,
        content: row.content,
        score,
        updated_at: row.updated_at,
      });
    }

    hits.sort((a, b) => b.score - a.score || b.updated_at - a.updated_at || a.id.localeCompare(b.id));
    return hits.slice(0, Math.floor(topK));
  };

  const listMemories: BotMemoryManager['listMemories'] = (botId, options = {}) => {
    const offset =
      options.offset !== undefined && Number.isFinite(options.offset) && options.offset > 0
        ? Math.floor(options.offset)
        : 0;
    if (options.limit !== undefined && Number.isFinite(options.limit) && options.limit > 0) {
      const rows = db
        .prepare(
          `SELECT * FROM bot_memories WHERE bot_id = ?
           ORDER BY updated_at DESC, rowid DESC
           LIMIT ? OFFSET ?`
        )
        .all(botId, Math.floor(options.limit), offset) as BotMemoryRow[];
      return rows.map(rowToMemory);
    }
    const rows = db
      .prepare(
        `SELECT * FROM bot_memories WHERE bot_id = ?
         ORDER BY updated_at DESC, rowid DESC
         LIMIT -1 OFFSET ?`
      )
      .all(botId, offset) as BotMemoryRow[];
    return rows.map(rowToMemory);
  };

  const deleteMemory: BotMemoryManager['deleteMemory'] = (id) => {
    const result = db.prepare('DELETE FROM bot_memories WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  };

  const updateMemory: BotMemoryManager['updateMemory'] = async (id, params) => {
    const existing = getRowById(id);
    if (!existing) {
      throw new Error(`Memory not found: ${id}`);
    }
    if (params.kind !== undefined) {
      assertMemoryKind(params.kind);
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    let contentChanged = false;
    let nextContent = existing.content;

    if (params.content !== undefined) {
      const normalized = normalizeContent(params.content);
      if (normalized !== existing.content) {
        contentChanged = true;
        nextContent = normalized;
      }
      sets.push('content = ?');
      values.push(nextContent);
    }
    if (params.kind !== undefined) {
      sets.push('kind = ?');
      values.push(params.kind);
    }
    if (contentChanged) {
      const embedding = await tryEmbed(nextContent);
      sets.push('embedding = ?');
      values.push(embedding ? encodeEmbedding(embedding) : null);
    }
    const timestamp = now();
    sets.push('updated_at = ?');
    values.push(timestamp);
    values.push(id);
    db.prepare(`UPDATE bot_memories SET ${sets.join(', ')} WHERE id = ?`).run(...values);

    const updated = getRowById(id);
    if (!updated) {
      throw new Error(`Memory not found: ${id}`);
    }
    return rowToMemory(updated);
  };

  const countMemories: BotMemoryManager['countMemories'] = (botId) => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM bot_memories WHERE bot_id = ?').get(botId) as
      | { count: number | bigint }
      | undefined;
    return row ? Number(row.count) : 0;
  };

  const ensureEmbedded: BotMemoryManager['ensureEmbedded'] = async (botId) => {
    const rows = db
      .prepare(
        `SELECT id, content FROM bot_memories
         WHERE bot_id = ? AND embedding IS NULL
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(botId) as MemoryEmbeddingRow[];
    if (rows.length === 0) {
      return 0;
    }
    const processBatchAt = async (start: number): Promise<number> => {
      if (start >= rows.length) {
        return 0;
      }
      const batch = rows.slice(start, start + EMBEDDING_BACKFILL_BATCH_SIZE);
      const outcomes = await Promise.all(
        batch.map(async (row): Promise<boolean> => {
          const embedding = await tryEmbed(row.content);
          if (!embedding) return false;
          db.prepare('UPDATE bot_memories SET embedding = ? WHERE id = ? AND embedding IS NULL').run(
            encodeEmbedding(embedding),
            row.id
          );
          return true;
        })
      );
      return outcomes.filter(Boolean).length + (await processBatchAt(start + EMBEDDING_BACKFILL_BATCH_SIZE));
    };
    return await processBatchAt(0);
  };

  return {
    rememberMemory,
    recallMemories,
    listMemories,
    deleteMemory,
    updateMemory,
    countMemories,
    ensureEmbedded,
  };
}

/** A single conversation turn passed to the memory extraction prompt builder. */
export type MemoryExtractionTurn = {
  role: string;
  content: string;
};

/** An extracted memory candidate. */
export type ExtractedMemory = {
  kind: BotMemoryKind;
  content: string;
};

const formatTurnRole = (role: string): string => {
  const normalized = role.trim().toLowerCase();
  if (normalized === 'user') return 'User';
  if (normalized === 'assistant' || normalized === 'bot') return 'Assistant';
  if (normalized === 'system') return 'System';
  if (!normalized) return 'Unknown';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

/**
 * Build a prompt for a cheap LLM call that extracts durable memories from a
 * short recent-conversation transcript as strict JSON.
 */
export function buildMemoryExtractionPrompt(botName: string, recentTurns: ReadonlyArray<MemoryExtractionTurn>): string {
  const name = botName.trim() || 'the assistant';
  const transcript = recentTurns
    .map((turn) => {
      const content = turn.content.trim();
      return content ? `${formatTurnRole(turn.role)}: ${content}` : '';
    })
    .filter((line) => line.length > 0)
    .join('\n');

  return [
    `You are ${name}, a long-lived personal assistant.`,
    'Review the recent conversation transcript below and extract only durable memories worth keeping for future conversations.',
    '',
    'Rules:',
    '- Extract stable facts, preferences, decisions, or worklog entries about the user.',
    '- Do not repeat ephemeral task details, greetings, or one-off context.',
    '- Write each memory in the third person about the user, concise and self-contained.',
    '- kind must be one of: "fact", "preference", "decision", "worklog".',
    `- Return at most ${MAX_MEMORY_EXTRACTION_ITEMS} items.`,
    '- Respond with ONLY a valid JSON array of objects like [{"kind":"fact","content":"..."}].',
    '- Do not include markdown fences, explanations, or any other text.',
    '',
    'Transcript:',
    transcript || '(no recent turns)',
  ].join('\n');
}

const tryParseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const readBalancedArray = (text: string, start: number): string | null => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === '[') {
      depth += 1;
    } else if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, index + 1);
      }
      if (depth < 0) {
        return null;
      }
    }
  }
  return null;
};

const extractJsonArray = (text: string): unknown[] | null => {
  const direct = tryParseJson(text.trim());
  if (Array.isArray(direct)) {
    return direct;
  }
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '[') continue;
    const candidate = readBalancedArray(text, index);
    if (!candidate) continue;
    const parsed = tryParseJson(candidate);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  }
  return null;
};

const extractFencedContent = (response: string): string => {
  const completeFence = /```(?:json)?\s*([\s\S]*?)```/i.exec(response);
  if (completeFence) {
    return completeFence[1];
  }
  return response.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Parse an LLM memory-extraction response into validated memory candidates.
 * Tolerates code fences and surrounding prose; returns [] on garbage.
 */
export function parseMemoryExtraction(response: string): ExtractedMemory[] {
  if (typeof response !== 'string' || !response.trim()) {
    return [];
  }
  const parsed = extractJsonArray(extractFencedContent(response.trim()));
  if (!parsed) {
    return [];
  }

  const results: ExtractedMemory[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (results.length >= MAX_MEMORY_EXTRACTION_ITEMS) break;
    if (!isRecord(item)) continue;
    if (typeof item.kind !== 'string' || typeof item.content !== 'string') continue;
    const kind = item.kind.trim().toLowerCase();
    if (!isBotMemoryKind(kind)) continue;
    const content = item.content.trim().slice(0, MAX_MEMORY_CONTENT_LENGTH);
    if (!content) continue;
    const key = `${kind}\u0000${content.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ kind, content });
  }
  return results;
}
