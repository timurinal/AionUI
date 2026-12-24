/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * Configuration for the local embedding endpoint.
 */
export type EmbeddingConfig = {
  baseUrl: string;
  model: string;
};

/** Default local Ollama embedding endpoint and model. */
export const DEFAULT_EMBEDDING_CONFIG: EmbeddingConfig = {
  baseUrl: 'http://127.0.0.1:11434',
  model: 'nomic-embed-text',
};

/** Timeout for a single embedding HTTP request. */
export const EMBEDDING_REQUEST_TIMEOUT_MS = 20_000;

const MAX_ERROR_BODY_SNIPPET = 300;

const normalizeBaseUrl = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, '');

/**
 * Resolve a (possibly partial or stored) embedding config with defaults applied.
 */
export function resolveEmbeddingConfig(config?: Partial<EmbeddingConfig> | null): EmbeddingConfig {
  const baseUrl = normalizeBaseUrl(config?.baseUrl ?? '') || DEFAULT_EMBEDDING_CONFIG.baseUrl;
  const model = (config?.model ?? '').trim() || DEFAULT_EMBEDDING_CONFIG.model;
  return { baseUrl, model };
}

/**
 * Load the persisted embedding config, falling back to defaults on any failure.
 */
export async function getEmbeddingConfig(): Promise<EmbeddingConfig> {
  try {
    const { ProcessConfig } = await import('@process/utils/initStorage');
    const stored = await ProcessConfig.get('botEmbeddingConfig');
    return resolveEmbeddingConfig(stored);
  } catch (error) {
    console.warn('[bot-memory] Failed to read embedding config, using defaults:', error);
    return { ...DEFAULT_EMBEDDING_CONFIG };
  }
}

/**
 * Persist a partial embedding config update and return the resolved config.
 */
export async function setEmbeddingConfig(config: Partial<EmbeddingConfig>): Promise<EmbeddingConfig> {
  const { ProcessConfig } = await import('@process/utils/initStorage');
  const existing = await ProcessConfig.get('botEmbeddingConfig').catch((): undefined => undefined);
  const next = resolveEmbeddingConfig({ ...existing, ...config });
  await ProcessConfig.set('botEmbeddingConfig', next);
  return next;
}

/**
 * Normalize a numeric vector to unit length (L2 norm).
 */
export function normalizeEmbedding(values: ArrayLike<number>): Float32Array {
  const length = values.length;
  if (length === 0) {
    throw new Error('Embedding vector is empty.');
  }
  let sumSquares = 0;
  for (let index = 0; index < length; index += 1) {
    const value = values[index];
    if (!Number.isFinite(value)) {
      throw new Error(`Embedding vector contains a non-finite value at index ${index}.`);
    }
    sumSquares += value * value;
  }
  if (sumSquares === 0) {
    throw new Error('Embedding vector has zero magnitude.');
  }
  const norm = Math.sqrt(sumSquares);
  const normalized = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    normalized[index] = values[index] / norm;
  }
  return normalized;
}

/**
 * Cosine similarity between two vectors in [-1, 1].
 * Returns 0 for zero vectors or vectors with mismatched dimensions.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const valueA = a[index];
    const valueB = b[index];
    dot += valueA * valueB;
    normA += valueA * valueA;
    normB += valueB * valueB;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  const similarity = dot / Math.sqrt(normA * normB);
  return Math.max(-1, Math.min(1, similarity));
}

type FetchResponse = {
  ok: boolean;
  status: number;
  bodyText: string;
};

const formatUnknownError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const postJson = async (url: string, payload: unknown): Promise<FetchResponse> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMBEDDING_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    return { ok: response.ok, status: response.status, bodyText };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`Embedding request to ${url} timed out after ${EMBEDDING_REQUEST_TIMEOUT_MS}ms.`, {
        cause: error,
      });
    }
    throw new Error(`Embedding request to ${url} failed: ${formatUnknownError(error)}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
};

const snippet = (bodyText: string): string => bodyText.trim().slice(0, MAX_ERROR_BODY_SNIPPET) || '<empty body>';

const parseJsonBody = (bodyText: string, url: string): unknown => {
  try {
    return JSON.parse(bodyText) as unknown;
  } catch (error) {
    throw new Error(`Embedding endpoint ${url} returned invalid JSON: ${formatUnknownError(error)}`, {
      cause: error,
    });
  }
};

const isNumberArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'number');

const extractVector = (value: unknown, source: string): Float32Array => {
  if (!isNumberArray(value)) {
    throw new Error(`Embedding endpoint ${source} returned an unexpected response shape.`);
  }
  try {
    return normalizeEmbedding(value);
  } catch (error) {
    throw new Error(`Embedding endpoint ${source} returned an invalid vector: ${formatUnknownError(error)}`, {
      cause: error,
    });
  }
};

const extractOllamaEmbedding = (payload: unknown, source: string): Float32Array => {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error(`Embedding endpoint ${source} returned an unexpected response shape.`);
  }
  const embeddings = (payload as { embeddings?: unknown }).embeddings;
  if (!Array.isArray(embeddings) || embeddings.length === 0) {
    throw new Error(`Embedding endpoint ${source} returned no embeddings.`);
  }
  return extractVector(embeddings[0], source);
};

const extractOpenAiEmbedding = (payload: unknown, source: string): Float32Array => {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error(`Embedding endpoint ${source} returned an unexpected response shape.`);
  }
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`Embedding endpoint ${source} returned no embedding data.`);
  }
  const first = data[0];
  if (typeof first !== 'object' || first === null) {
    throw new Error(`Embedding endpoint ${source} returned an unexpected response shape.`);
  }
  return extractVector((first as { embedding?: unknown }).embedding, source);
};

/**
 * Embed text using a local Ollama or OpenAI-compatible endpoint.
 *
 * Tries Ollama's `/api/embed` first, falling back to `/v1/embeddings` when the
 * Ollama route responds with 404. The returned vector is normalized to unit length.
 */
export async function embedText(config: EmbeddingConfig, text: string): Promise<Float32Array> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const model = config.model.trim();
  if (!baseUrl) {
    throw new Error('Embedding baseUrl is required.');
  }
  if (!model) {
    throw new Error('Embedding model is required.');
  }
  if (!text.trim()) {
    throw new Error('Cannot embed empty text.');
  }

  const ollamaUrl = `${baseUrl}/api/embed`;
  const ollamaResponse = await postJson(ollamaUrl, { model, input: [text] });
  if (ollamaResponse.status !== 404) {
    if (!ollamaResponse.ok) {
      throw new Error(
        `Embedding request to ${ollamaUrl} failed with status ${ollamaResponse.status}: ${snippet(ollamaResponse.bodyText)}`
      );
    }
    const payload = parseJsonBody(ollamaResponse.bodyText, ollamaUrl);
    return extractOllamaEmbedding(payload, ollamaUrl);
  }

  const openAiUrl = `${baseUrl}/v1/embeddings`;
  const openAiResponse = await postJson(openAiUrl, { model, input: text });
  if (!openAiResponse.ok) {
    throw new Error(
      `Embedding request to ${openAiUrl} failed with status ${openAiResponse.status}: ${snippet(openAiResponse.bodyText)}`
    );
  }
  const payload = parseJsonBody(openAiResponse.bodyText, openAiUrl);
  return extractOpenAiEmbedding(payload, openAiUrl);
}
