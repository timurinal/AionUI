/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initSchema } from '@process/services/database/schema';
import {
  createVaultService,
  VaultServiceError,
  type VaultCrypto,
  type VaultService,
} from '@process/services/vault/vaultService';
import { TestSqliteDriver } from '../_helpers/testSqliteDriver';

const encodeCiphertext = (plainText: string): Buffer =>
  Buffer.from(`cipher:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8');

const decodeCiphertext = (encrypted: Buffer): string => {
  const text = Buffer.isBuffer(encrypted) ? encrypted.toString('utf8') : Buffer.from(encrypted).toString('utf8');
  if (!text.startsWith('cipher:')) {
    throw new Error('invalid ciphertext');
  }
  return Buffer.from(text.slice('cipher:'.length), 'base64').toString('utf8');
};

const createFakeCrypto = (initialAvailable = true) => {
  let available = initialAvailable;
  const crypto: VaultCrypto = {
    isEncryptionAvailable: () => available,
    encryptString: (plainText) => encodeCiphertext(plainText),
    decryptString: (encrypted) => decodeCiphertext(encrypted),
  };
  return {
    crypto,
    setAvailable: (value: boolean) => {
      available = value;
    },
  };
};

const expectVaultError = async (fn: () => unknown, code: VaultServiceError['code']): Promise<void> => {
  try {
    await fn();
    throw new Error('Expected VaultServiceError');
  } catch (error) {
    expect(error).toBeInstanceOf(VaultServiceError);
    expect((error as VaultServiceError).code).toBe(code);
  }
};

describe('vaultService', () => {
  let driver: TestSqliteDriver;
  let fakeCrypto: ReturnType<typeof createFakeCrypto>;
  let service: VaultService;

  beforeEach(() => {
    driver = new TestSqliteDriver();
    initSchema(driver);
    fakeCrypto = createFakeCrypto();
    service = createVaultService(driver, fakeCrypto.crypto);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    driver.close();
  });

  it('creates, lists, reveals, updates and deletes encrypted items', () => {
    const fields = {
      url: 'https://mail.proton.me',
      username: 'bot@proton.me',
      password: 'correct horse battery staple',
    };
    const created = service.createVaultItem({
      kind: 'login',
      label: 'Proton Mail',
      hint: 'IMAP password for Proton Mail Bridge',
      fields,
    });

    expect(created).toMatchObject({
      kind: 'login',
      label: 'Proton Mail',
      hint: 'IMAP password for Proton Mail Bridge',
    });
    expect(created.id).toBeTruthy();
    expect(created.createdAt).toBeTypeOf('number');
    expect(created.updatedAt).toBeTypeOf('number');
    expect(created).not.toHaveProperty('fields');
    expect(JSON.stringify(created)).not.toContain(fields.password);

    const listed = service.listVaultItems();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEqual(created);
    expect(listed[0]).not.toHaveProperty('fields');

    const rawRow = driver.prepare('SELECT label, hint, fields_enc FROM vault_items WHERE id = ?').get(created.id) as {
      label: string;
      hint: string;
      fields_enc: Uint8Array;
    };
    expect(rawRow.label).toBe('Proton Mail');
    expect(rawRow.hint).toBe('IMAP password for Proton Mail Bridge');
    const storedText = Buffer.from(rawRow.fields_enc).toString('utf8');
    expect(storedText).not.toContain('correct horse battery staple');
    expect(storedText.startsWith('cipher:')).toBe(true);

    expect(service.revealVaultItem(created.id)).toEqual(fields);

    const updatedHint = service.updateVaultItem(created.id, {
      label: 'Proton Mail Bridge',
      hint: 'Updated hint',
    });
    expect(updatedHint.label).toBe('Proton Mail Bridge');
    expect(updatedHint.hint).toBe('Updated hint');
    expect(updatedHint.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
    expect(service.revealVaultItem(created.id)).toEqual(fields);

    const newFields = { username: 'bot@proton.me', password: 'new-secret-value' };
    const updatedFields = service.updateVaultItem(created.id, { fields: newFields });
    expect(updatedFields.label).toBe('Proton Mail Bridge');
    expect(service.revealVaultItem(created.id)).toEqual(newFields);

    const clearedHint = service.updateVaultItem(created.id, { hint: null });
    expect(clearedHint.hint).toBeUndefined();

    service.deleteVaultItem(created.id);
    expect(service.listVaultItems()).toEqual([]);
    expect(() => service.revealVaultItem(created.id)).toThrow('Vault item not found');
  });

  it('finds items by label fragment with exact matches preferred', () => {
    const proton = service.createVaultItem({
      kind: 'login',
      label: 'Proton Mail',
      hint: 'Personal mailbox',
      fields: { password: 'one' },
    });
    service.createVaultItem({
      kind: 'secret',
      label: 'Proton Bridge API',
      hint: 'Bridge token',
      fields: { value: 'two' },
    });
    service.createVaultItem({
      kind: 'card',
      label: 'Travel Card',
      fields: { number: '4111', cvc: '123' },
    });

    expect(service.findVaultItemByLabel('proton')).toEqual(proton);
    expect(service.findVaultItemByLabel('  PROTON MAIL ')).toEqual(proton);
    expect(service.findVaultItemByLabel('bridge'))?.toMatchObject({ label: 'Proton Bridge API' });
    expect(service.findVaultItemByLabel('missing')).toBeNull();
    expect(service.findVaultItemByLabel('   ')).toBeNull();
  });

  it('rejects writes and reads when encryption is unavailable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const existing = service.createVaultItem({
      kind: 'secret',
      label: 'Existing Secret',
      fields: { value: 'hidden-value' },
    });

    fakeCrypto.setAvailable(false);
    await expectVaultError(
      () =>
        service.createVaultItem({
          kind: 'secret',
          label: 'Blocked Secret',
          fields: { value: 'must-not-leak' },
        }),
      'ENCRYPTION_UNAVAILABLE'
    );
    expect(service.listVaultItems().map((item) => item.label)).toEqual(['Existing Secret']);

    await expectVaultError(() => service.revealVaultItem(existing.id), 'ENCRYPTION_UNAVAILABLE');
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('unavailable');
    expect(logged).not.toContain('hidden-value');
    expect(logged).not.toContain('must-not-leak');
  });

  it('returns a typed error for corrupt ciphertext or encrypted data', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const item = service.createVaultItem({
      kind: 'login',
      label: 'Corrupt Me',
      fields: { password: 'super-secret' },
    });

    driver
      .prepare('UPDATE vault_items SET fields_enc = ? WHERE id = ?')
      .run(Buffer.from('not-a-valid-ciphertext', 'utf8'), item.id);
    await expectVaultError(() => service.revealVaultItem(item.id), 'DECRYPTION_FAILED');

    driver
      .prepare('UPDATE vault_items SET fields_enc = ? WHERE id = ?')
      .run(fakeCrypto.crypto.encryptString('{"password": 123}'), item.id);
    await expectVaultError(() => service.revealVaultItem(item.id), 'DECRYPTION_FAILED');
  });

  it('validates kind, label, fields and missing items', async () => {
    await expectVaultError(
      () =>
        service.createVaultItem({
          kind: 'unknown' as unknown as 'login',
          label: 'Bad',
          fields: { value: 'x' },
        }),
      'INVALID_KIND'
    );
    await expectVaultError(
      () => service.createVaultItem({ kind: 'secret', label: '   ', fields: { value: 'x' } }),
      'INVALID_LABEL'
    );
    await expectVaultError(
      () =>
        service.createVaultItem({
          kind: 'secret',
          label: 'Bad Fields',
          fields: { value: 42 } as unknown as Record<string, string>,
        }),
      'INVALID_FIELDS'
    );
    expect(() => service.updateVaultItem('missing', { label: 'Nope' })).toThrow('Vault item not found');
    expect(() => service.revealVaultItem('missing')).toThrow('Vault item not found');
  });
});
