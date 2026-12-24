/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cosineSimilarity,
  DEFAULT_EMBEDDING_CONFIG,
  embedText,
  getEmbeddingConfig,
  normalizeEmbedding,
  resolveEmbeddingConfig,
  setEmbeddingConfig,
} from '@process/services/bots/embeddingClient';

const processConfigMock = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}));

vi.mock('@process/utils/initStorage', () => ({
  ProcessConfig: processConfigMock,
}));

describe('embeddingClient math helpers', () => {
  it('computes cosine similarity for normalized, unnormalized, and mismatched vectors', () => {
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBeCloseTo(1, 6);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBeCloseTo(0, 6);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([-1, 0]))).toBeCloseTo(-1, 6);
    expect(cosineSimilarity(new Float32Array([3, 4]), new Float32Array([6, 8]))).toBeCloseTo(1, 6);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([1, 0, 0]))).toBe(0);
    expect(cosineSimilarity(new Float32Array([0, 0]), new Float32Array([1, 0]))).toBe(0);
  });

  it('normalizes embeddings and rejects invalid vectors', () => {
    const normalized = normalizeEmbedding([3, 4]);
    expect(normalized[0]).toBeCloseTo(0.6, 6);
    expect(normalized[1]).toBeCloseTo(0.8, 6);
    expect(() => normalizeEmbedding([])).toThrow('Embedding vector is empty.');
    expect(() => normalizeEmbedding([0, 0])).toThrow('zero magnitude');
    expect(() => normalizeEmbedding([1, Number.NaN])).toThrow('non-finite');
  });
});

describe('embedText', () => {
  const config = { baseUrl: 'http://127.0.0.1:11434/', model: 'nomic-embed-text' };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('calls the Ollama /api/embed endpoint and normalizes the result', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ embeddings: [[3, 4]] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await embedText(config, 'hello world');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/embed');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ model: 'nomic-embed-text', input: ['hello world'] });
    expect(result).toBeInstanceOf(Float32Array);
    expect(result[0]).toBeCloseTo(0.6, 6);
    expect(result[1]).toBeCloseTo(0.8, 6);
  });

  it('falls back to the OpenAI /v1/embeddings endpoint on 404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [0, 5] }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await embedText(config, 'fallback');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/embed');
    expect(fetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:11434/v1/embeddings');
    const init = fetchMock.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ model: 'nomic-embed-text', input: 'fallback' });
    expect(result[1]).toBeCloseTo(1, 6);
  });

  it('throws descriptive errors for HTTP failures, network errors, and malformed payloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('server exploded', { status: 500 }))
    );
    await expect(embedText(config, 'hello')).rejects.toThrow(
      'http://127.0.0.1:11434/api/embed failed with status 500: server exploded'
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connect ECONNREFUSED');
      })
    );
    await expect(embedText(config, 'hello')).rejects.toThrow('connect ECONNREFUSED');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ embeddings: [] }), { status: 200 }))
    );
    await expect(embedText(config, 'hello')).rejects.toThrow('returned no embeddings');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json', { status: 200 }))
    );
    await expect(embedText(config, 'hello')).rejects.toThrow('returned invalid JSON');

    await expect(embedText(config, '   ')).rejects.toThrow('Cannot embed empty text.');
  });
});

describe('embedding config persistence', () => {
  beforeEach(() => {
    processConfigMock.get.mockReset();
    processConfigMock.set.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('resolves partial configs with defaults and trims trailing slashes', () => {
    expect(DEFAULT_EMBEDDING_CONFIG).toEqual({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'nomic-embed-text',
    });
    expect(resolveEmbeddingConfig(null)).toEqual(DEFAULT_EMBEDDING_CONFIG);
    expect(resolveEmbeddingConfig({ baseUrl: 'http://localhost:1234///', model: ' mxbai ' })).toEqual({
      baseUrl: 'http://localhost:1234',
      model: 'mxbai',
    });
    expect(resolveEmbeddingConfig({ baseUrl: '  ', model: '' })).toEqual(DEFAULT_EMBEDDING_CONFIG);
  });

  it('reads botEmbeddingConfig from ProcessConfig and falls back to defaults', async () => {
    processConfigMock.get.mockResolvedValue(undefined);
    expect(await getEmbeddingConfig()).toEqual(DEFAULT_EMBEDDING_CONFIG);
    expect(processConfigMock.get).toHaveBeenCalledWith('botEmbeddingConfig');

    processConfigMock.get.mockResolvedValue({ baseUrl: 'http://host:9000', model: 'custom-embed' });
    expect(await getEmbeddingConfig()).toEqual({ baseUrl: 'http://host:9000', model: 'custom-embed' });

    processConfigMock.get.mockRejectedValue(new Error('disk unavailable'));
    expect(await getEmbeddingConfig()).toEqual(DEFAULT_EMBEDDING_CONFIG);
  });

  it('persists merged botEmbeddingConfig updates', async () => {
    processConfigMock.get.mockResolvedValue({ baseUrl: 'http://host:9000', model: 'old-model' });
    processConfigMock.set.mockImplementation(async (_key: string, value: unknown) => value);

    const saved = await setEmbeddingConfig({ model: 'new-model' });
    expect(saved).toEqual({ baseUrl: 'http://host:9000', model: 'new-model' });
    expect(processConfigMock.set).toHaveBeenCalledWith('botEmbeddingConfig', {
      baseUrl: 'http://host:9000',
      model: 'new-model',
    });
  });
});
