/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

export type SecureFormStatus = 'pending' | 'stored' | 'denied';

export type SecureFormMeta = {
  alias: string;
  reason: string;
  status: SecureFormStatus;
};

export type PendingSecureForm = {
  messageId: string;
  botId: string;
  alias: string;
  reason: string;
  resolve: (status: 'stored' | 'denied') => void;
};

const pendingSecureForms = new Map<string, PendingSecureForm>();

/**
 * Register a pending credential request keyed by the secure_form message id.
 */
export function registerPendingSecureForm(entry: PendingSecureForm): void {
  pendingSecureForms.set(entry.messageId, entry);
}

/**
 * Look up a pending credential request without consuming it.
 */
export function getPendingSecureForm(messageId: string): PendingSecureForm | undefined {
  return pendingSecureForms.get(messageId);
}

/**
 * Remove a pending credential request once it has been handled.
 */
export function removePendingSecureForm(messageId: string): PendingSecureForm | undefined {
  const entry = pendingSecureForms.get(messageId);
  pendingSecureForms.delete(messageId);
  return entry;
}

/**
 * Clear all pending credential requests (primarily for tests/shutdown).
 */
export function clearPendingSecureForms(): void {
  pendingSecureForms.clear();
}
