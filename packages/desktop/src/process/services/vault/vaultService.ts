/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import path from 'path';
import { uuid } from '@/common/utils';
import { ensureDirectory } from '@process/utils';
import type { ISqliteDriver } from '@process/services/database/drivers/ISqliteDriver';
import { runMigrations } from '@process/services/database/migrations';
import { resolveLegacyDatabasePath } from '@process/services/database/runLegacyDatabaseMigrations';
import {
  CURRENT_DB_VERSION,
  getDatabaseVersion,
  initSchema,
  setDatabaseVersion,
} from '@process/services/database/schema';

export type VaultItemKind = 'login' | 'secret' | 'card' | 'contact';

export type VaultItemMeta = {
  id: string;
  kind: VaultItemKind;
  label: string;
  hint?: string;
  createdAt: number;
  updatedAt: number;
};

export type VaultItemFields = Record<string, string>;

export type VaultCrypto = {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
};

export type VaultServiceErrorCode =
  | 'ENCRYPTION_UNAVAILABLE'
  | 'ENCRYPTION_FAILED'
  | 'DECRYPTION_FAILED'
  | 'INVALID_FIELDS'
  | 'INVALID_KIND'
  | 'INVALID_LABEL'
  | 'NOT_FOUND';

export class VaultServiceError extends Error {
  readonly code: VaultServiceErrorCode;

  constructor(code: VaultServiceErrorCode, message: string) {
    super(message);
    this.name = 'VaultServiceError';
    this.code = code;
  }
}

export type CreateVaultItemParams = {
  kind: VaultItemKind;
  label: string;
  hint?: string;
  fields: VaultItemFields;
};

export type UpdateVaultItemParams = {
  label?: string;
  hint?: string | null;
  fields?: VaultItemFields;
};

export type VaultService = {
  createVaultItem: (params: CreateVaultItemParams) => VaultItemMeta;
  updateVaultItem: (id: string, params: UpdateVaultItemParams) => VaultItemMeta;
  deleteVaultItem: (id: string) => void;
  listVaultItems: () => VaultItemMeta[];
  revealVaultItem: (id: string) => VaultItemFields;
  findVaultItemByLabel: (labelFragment: string) => VaultItemMeta | null;
};

type VaultItemRow = {
  id: string;
  kind: string;
  label: string;
  hint: string | null;
  fields_enc?: unknown;
  created_at: number;
  updated_at: number;
};

type VaultRowWithFields = VaultItemRow & { fields_enc: unknown };

type SafeStorageLike = {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
};

const VAULT_ITEM_KINDS: ReadonlySet<string> = new Set(['login', 'secret', 'card', 'contact']);

const isVaultItemKind = (kind: string): kind is VaultItemKind => VAULT_ITEM_KINDS.has(kind);

const isStringRecord = (value: unknown): value is VaultItemFields => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  return Object.values(value as Record<string, unknown>).every((entry) => typeof entry === 'string');
};

const validateFields = (fields: VaultItemFields): void => {
  if (!isStringRecord(fields)) {
    throw new VaultServiceError('INVALID_FIELDS', 'Vault item fields must be a record of string values');
  }
};

const validateLabel = (label: string): void => {
  if (typeof label !== 'string' || label.trim().length === 0) {
    throw new VaultServiceError('INVALID_LABEL', 'Vault item label must be a non-empty string');
  }
};

const validateKind = (kind: string): void => {
  if (!isVaultItemKind(kind)) {
    throw new VaultServiceError('INVALID_KIND', `Unsupported vault item kind: ${kind}`);
  }
};

const rowToMeta = (row: VaultItemRow): VaultItemMeta => ({
  id: row.id,
  kind: row.kind as VaultItemKind,
  label: row.label,
  ...(row.hint !== null && row.hint !== undefined ? { hint: row.hint } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const byShortestLabel = (left: VaultItemMeta, right: VaultItemMeta): number =>
  left.label.length - right.label.length || left.label.localeCompare(right.label);

const toBuffer = (value: unknown): Buffer => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (Array.isArray(value) && value.every((byte) => typeof byte === 'number')) {
    return Buffer.from(value as number[]);
  }
  throw new VaultServiceError('DECRYPTION_FAILED', 'Stored vault item ciphertext is not valid binary data');
};

/**
 * Adapt Electron's safeStorage API into the vault crypto interface.
 */
export function createSafeStorageCrypto(safeStorage: SafeStorageLike): VaultCrypto {
  return {
    isEncryptionAvailable: () => {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encryptString: (plainText) => safeStorage.encryptString(plainText),
    decryptString: (encrypted) => safeStorage.decryptString(encrypted),
  };
}

/**
 * Create a vault service bound to an open SQLite driver.
 *
 * Secret fields are encrypted with the injected crypto implementation; labels and
 * hints stay plaintext so bots can choose an entry without seeing secrets.
 */
export function createVaultService(db: ISqliteDriver, crypto: VaultCrypto): VaultService {
  const ensureEncryptionAvailable = (): void => {
    let available = false;
    try {
      available = crypto.isEncryptionAvailable();
    } catch {
      available = false;
    }
    if (!available) {
      console.error('[Vault] Secure storage encryption (safeStorage) is unavailable; refusing to access secrets.');
      throw new VaultServiceError(
        'ENCRYPTION_UNAVAILABLE',
        'Secure storage encryption is not available on this system'
      );
    }
  };

  const encryptFields = (fields: VaultItemFields): Buffer => {
    validateFields(fields);
    ensureEncryptionAvailable();
    try {
      const encrypted = crypto.encryptString(JSON.stringify(fields));
      if (!Buffer.isBuffer(encrypted)) {
        return Buffer.from(encrypted as Uint8Array);
      }
      return encrypted;
    } catch {
      console.error('[Vault] Failed to encrypt vault item fields.');
      throw new VaultServiceError('ENCRYPTION_FAILED', 'Failed to encrypt vault item fields');
    }
  };

  const decryptFields = (id: string, encrypted: unknown): VaultItemFields => {
    ensureEncryptionAvailable();
    let decrypted: string;
    try {
      decrypted = crypto.decryptString(toBuffer(encrypted));
    } catch {
      console.error(`[Vault] Failed to decrypt vault item ${id}.`);
      throw new VaultServiceError('DECRYPTION_FAILED', `Failed to decrypt vault item ${id}`);
    }
    try {
      const parsed = JSON.parse(decrypted) as unknown;
      if (!isStringRecord(parsed)) {
        throw new Error('invalid fields');
      }
      return parsed;
    } catch {
      console.error(`[Vault] Vault item ${id} contains invalid encrypted field data.`);
      throw new VaultServiceError('DECRYPTION_FAILED', `Vault item data is corrupted: ${id}`);
    }
  };

  const getRow = (id: string): VaultItemRow => {
    const row = db.prepare('SELECT * FROM vault_items WHERE id = ?').get(id) as VaultItemRow | undefined;
    if (!row) {
      throw new VaultServiceError('NOT_FOUND', `Vault item not found: ${id}`);
    }
    return row;
  };

  const getMeta = (id: string): VaultItemMeta => {
    const row = db
      .prepare('SELECT id, kind, label, hint, created_at, updated_at FROM vault_items WHERE id = ?')
      .get(id) as VaultItemRow | undefined;
    if (!row) {
      throw new VaultServiceError('NOT_FOUND', `Vault item not found: ${id}`);
    }
    return rowToMeta(row);
  };

  const createVaultItem: VaultService['createVaultItem'] = (params) => {
    validateKind(params.kind);
    validateLabel(params.label);
    const fieldsEnc = encryptFields(params.fields);
    const id = uuid(36);
    const now = Date.now();
    db.prepare(
      `INSERT INTO vault_items (id, kind, label, hint, fields_enc, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, params.kind, params.label, params.hint ?? null, fieldsEnc, now, now);
    return getMeta(id);
  };

  const updateVaultItem: VaultService['updateVaultItem'] = (id, params) => {
    getRow(id);
    const sets: string[] = [];
    const values: unknown[] = [];

    if (params.label !== undefined) {
      validateLabel(params.label);
      sets.push('label = ?');
      values.push(params.label);
    }
    if ('hint' in params) {
      sets.push('hint = ?');
      values.push(params.hint ?? null);
    }
    if (params.fields !== undefined) {
      const fieldsEnc = encryptFields(params.fields);
      sets.push('fields_enc = ?');
      values.push(fieldsEnc);
    }

    sets.push('updated_at = ?');
    values.push(Date.now());
    values.push(id);

    db.prepare(`UPDATE vault_items SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    return getMeta(id);
  };

  const deleteVaultItem: VaultService['deleteVaultItem'] = (id) => {
    db.prepare('DELETE FROM vault_items WHERE id = ?').run(id);
  };

  const listVaultItems: VaultService['listVaultItems'] = () => {
    const rows = db
      .prepare(
        `SELECT id, kind, label, hint, created_at, updated_at
         FROM vault_items
         ORDER BY label COLLATE NOCASE ASC, created_at ASC, id ASC`
      )
      .all() as VaultItemRow[];
    return rows.map(rowToMeta);
  };

  const revealVaultItem: VaultService['revealVaultItem'] = (id) => {
    const row = db.prepare('SELECT * FROM vault_items WHERE id = ?').get(id) as VaultRowWithFields | undefined;
    if (!row) {
      throw new VaultServiceError('NOT_FOUND', `Vault item not found: ${id}`);
    }
    return decryptFields(id, row.fields_enc);
  };

  const findVaultItemByLabel: VaultService['findVaultItemByLabel'] = (labelFragment) => {
    const needle = labelFragment.trim().toLowerCase();
    if (!needle) return null;
    const items = listVaultItems();
    const exact = items.find((item) => item.label.toLowerCase() === needle);
    if (exact) return exact;
    const startingWith = items.filter((item) => item.label.toLowerCase().startsWith(needle)).toSorted(byShortestLabel);
    if (startingWith.length > 0) return startingWith[0];
    const containing = items.filter((item) => item.label.toLowerCase().includes(needle)).toSorted(byShortestLabel);
    return containing[0] ?? null;
  };

  return {
    createVaultItem,
    updateVaultItem,
    deleteVaultItem,
    listVaultItems,
    revealVaultItem,
    findVaultItemByLabel,
  };
}

let defaultServicePromise: Promise<VaultService> | null = null;
let defaultDriver: ISqliteDriver | null = null;

async function openDefaultVaultService(): Promise<VaultService> {
  const dbPath = resolveLegacyDatabasePath();
  ensureDirectory(path.dirname(dbPath));
  const { BetterSqlite3Driver } = await import('@process/services/database/drivers/BetterSqlite3Driver');
  const driver = new BetterSqlite3Driver(dbPath);
  try {
    initSchema(driver);
    const currentVersion = getDatabaseVersion(driver);
    if (currentVersion < CURRENT_DB_VERSION) {
      runMigrations(driver, currentVersion, CURRENT_DB_VERSION);
      setDatabaseVersion(driver, CURRENT_DB_VERSION);
    }
    const electron = (await import('electron')) as unknown as { safeStorage?: SafeStorageLike };
    if (!electron.safeStorage) {
      console.error('[Vault] Electron safeStorage is unavailable; vault cannot be opened.');
      throw new VaultServiceError('ENCRYPTION_UNAVAILABLE', 'Electron safeStorage is not available');
    }
    defaultDriver = driver;
    return createVaultService(driver, createSafeStorageCrypto(electron.safeStorage));
  } catch (error) {
    driver.close();
    throw error;
  }
}

/**
 * Get the process-wide vault service, lazily opening and migrating the local database.
 */
export function getVaultService(): Promise<VaultService> {
  if (!defaultServicePromise) {
    defaultServicePromise = openDefaultVaultService().catch((error: unknown) => {
      defaultServicePromise = null;
      throw error;
    });
  }
  return defaultServicePromise;
}

/**
 * Close the process-wide vault database connection (primarily for shutdown/tests).
 */
export function closeVaultService(): void {
  defaultServicePromise = null;
  defaultDriver?.close();
  defaultDriver = null;
}
