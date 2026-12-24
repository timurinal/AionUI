/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchMessageObject, FetchQueryObject, ImapFlowOptions, MessageRange, SearchObject } from 'imapflow';
import {
  createEmailConnector,
  redactSecrets,
  type EmailConnectorConfig,
  type EmailConnectorDeps,
  type EmailImapClient,
  type EmailSmtpTransport,
  type EmailSmtpTransportOptions,
} from '@process/services/email/emailConnector';

async function* iterateItems<T>(items: T[]): AsyncGenerator<T> {
  for (const item of items) {
    yield item;
  }
}

const createMessage = (uid: number, overrides: Partial<FetchMessageObject> = {}): FetchMessageObject => ({
  seq: uid,
  uid,
  envelope: {
    messageId: `<message-${uid}@example.com>`,
    subject: `Subject ${uid}`,
    date: new Date('2026-01-02T03:04:05.000Z'),
    from: [{ name: 'Alice', address: 'alice@example.com' }],
    to: [{ name: 'Bot', address: 'bot@example.com' }],
  },
  bodyStructure: { type: 'text/plain' },
  source: Buffer.from(`Plain body for message ${uid}`, 'utf8'),
  ...overrides,
});

const makeConfig = (overrides: Partial<EmailConnectorConfig['poll']> = {}): EmailConnectorConfig => ({
  imap: {
    host: 'imap.example.com',
    port: 993,
    secure: true,
    auth: {
      user: 'bot@example.com',
      vaultItemId: 'vault-imap',
    },
  },
  smtp: {
    host: 'smtp.example.com',
    port: 465,
    secure: true,
    auth: {
      user: 'bot@example.com',
      vaultItemId: 'vault-smtp',
    },
  },
  poll: {
    folder: 'INBOX',
    intervalSec: 30,
    sinceUidWatermark: true,
    ...overrides,
  },
});

const createFakeImap = (behavior: {
  search: (query: SearchObject) => Promise<number[] | false | undefined>;
  messages?: FetchMessageObject[];
  connectError?: Error;
}) => {
  const release = vi.fn();
  const connect = vi.fn(async () => {
    if (behavior.connectError) throw behavior.connectError;
  });
  const logout = vi.fn(async () => {});
  const search = vi.fn(async (query: SearchObject) => behavior.search(query));
  const fetch = vi.fn((range: MessageRange, _query: FetchQueryObject) => {
    const uids = Array.isArray(range) ? range : [];
    const matching = (behavior.messages ?? []).filter((message) => uids.includes(message.uid));
    return iterateItems(matching);
  });
  const getMailboxLock = vi.fn(async () => ({ release }));
  const client: EmailImapClient = { connect, logout, getMailboxLock, search, fetch };
  const factory = vi.fn((_options: ImapFlowOptions): EmailImapClient => client);
  return { client, factory, connect, logout, search, fetch, getMailboxLock, release };
};

const createFakeSmtp = (
  behavior: { verify?: () => Promise<void>; sendMail?: () => Promise<{ messageId?: string }> } = {}
) => {
  const verify = vi.fn(async () => {
    if (behavior.verify) await behavior.verify();
  });
  const sendMail = vi.fn(async () => {
    if (behavior.sendMail) return behavior.sendMail();
    return { messageId: '<sent-message@example.com>' };
  });
  const transport: EmailSmtpTransport = { verify, sendMail };
  const factory = vi.fn((_options: EmailSmtpTransportOptions): EmailSmtpTransport => transport);
  return { transport, factory, verify, sendMail };
};

const makeVault = (passwords: Record<string, string>) => ({
  revealVaultItem: vi.fn((id: string) => {
    const password = passwords[id];
    if (!password) throw new Error(`Vault item not found: ${id}`);
    return { password };
  }),
});

const makeConnector = (
  options: {
    config?: EmailConnectorConfig;
    passwords?: Record<string, string>;
    imap?: ReturnType<typeof createFakeImap>;
    smtp?: ReturnType<typeof createFakeSmtp>;
    onNewMessages?: EmailConnectorDeps['onNewMessages'];
  } = {}
) => {
  const config = options.config ?? makeConfig();
  const vault = makeVault(options.passwords ?? { 'vault-imap': 'imap-password', 'vault-smtp': 'smtp-password' });
  const imap = options.imap ?? createFakeImap({ search: async () => [] });
  const smtp = options.smtp ?? createFakeSmtp();
  const connector = createEmailConnector(config, {
    vault,
    ...(options.onNewMessages ? { onNewMessages: options.onNewMessages } : {}),
    createImapClient: imap.factory,
    createSmtpTransport: smtp.factory,
  });
  return { connector, vault, imap, smtp, config };
};

describe('emailConnector', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('polls unseen messages once each using the in-memory UID watermark', async () => {
    const messages = [
      createMessage(1, { source: Buffer.from('Hello first body', 'utf8') }),
      createMessage(2, {
        source: Buffer.from(
          'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nHello second=20body',
          'utf8'
        ),
        bodyStructure: {
          type: 'multipart/mixed',
          childNodes: [
            { type: 'text/plain', part: '1' },
            {
              type: 'application/pdf',
              part: '2',
              disposition: 'attachment',
              dispositionParameters: { filename: 'report.pdf' },
            },
          ],
        },
        internalDate: new Date('2026-01-03T00:00:00.000Z'),
      }),
      createMessage(3),
      createMessage(4),
    ];
    const searchResponses: Array<number[] | false | undefined> = [[1, 2], [2, 3], [1, 2, 3], false];
    const searchMock = vi.fn(async () => searchResponses.shift());
    const imap = createFakeImap({ search: searchMock, messages });
    const { connector } = makeConnector({ imap });

    const first = await connector.pollOnce();
    expect(first.map((item) => item.uid)).toEqual([1, 2]);
    expect(first[0]).toEqual({
      uid: 1,
      messageId: '<message-1@example.com>',
      from: 'Alice <alice@example.com>',
      to: 'Bot <bot@example.com>',
      subject: 'Subject 1',
      date: '2026-01-02T03:04:05.000Z',
      snippet: 'Hello first body',
      hasAttachments: false,
    });
    expect(first[1]).toMatchObject({
      uid: 2,
      snippet: 'Hello second body',
      hasAttachments: true,
    });

    expect(searchMock).toHaveBeenNthCalledWith(1, { seen: false, uid: '1:*' });
    expect(imap.factory).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'imap.example.com',
        port: 993,
        secure: true,
        auth: { user: 'bot@example.com', pass: 'imap-password' },
        logger: false,
      })
    );
    expect(imap.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(imap.release).toHaveBeenCalledTimes(1);
    expect(imap.logout).toHaveBeenCalledTimes(1);

    const second = await connector.pollOnce();
    expect(second.map((item) => item.uid)).toEqual([3]);
    expect(searchMock).toHaveBeenNthCalledWith(2, { seen: false, uid: '3:*' });
    expect(imap.fetch).toHaveBeenLastCalledWith(
      [3],
      expect.objectContaining({ uid: true, envelope: true, bodyStructure: true })
    );

    const third = await connector.pollOnce();
    expect(third).toEqual([]);
    expect(searchMock).toHaveBeenNthCalledWith(3, { seen: false, uid: '4:*' });
    expect(imap.fetch).toHaveBeenCalledTimes(2);

    const fourth = await connector.pollOnce();
    expect(fourth).toEqual([]);
  });

  it('dedupes emitted UIDs even without a UID watermark range', async () => {
    const messages = [createMessage(1), createMessage(2)];
    const searchResponses: number[][] = [[1], [1, 2], [1, 2]];
    const searchMock = vi.fn(async () => searchResponses.shift() ?? []);
    const imap = createFakeImap({ search: searchMock, messages });
    const { connector } = makeConnector({ config: makeConfig({ sinceUidWatermark: false }), imap });

    expect((await connector.pollOnce()).map((item) => item.uid)).toEqual([1]);
    expect(searchMock).toHaveBeenNthCalledWith(1, { seen: false });
    expect((await connector.pollOnce()).map((item) => item.uid)).toEqual([2]);
    expect(await connector.pollOnce()).toEqual([]);
  });

  it('sends email through SMTP with the vault password', async () => {
    const smtp = createFakeSmtp({ sendMail: async () => ({ messageId: '<abc@example.com>' }) });
    const { connector, vault, config } = makeConnector({ smtp });

    const result = await connector.sendEmail({
      to: 'recipient@example.com',
      subject: 'Hello',
      bodyText: 'Plain body',
      bodyHtml: '<p>Plain body</p>',
      cc: 'copy@example.com',
      bcc: 'blind@example.com',
    });

    expect(result).toEqual({ messageId: '<abc@example.com>' });
    expect(vault.revealVaultItem).toHaveBeenCalledWith('vault-smtp');
    expect(smtp.factory).toHaveBeenCalledWith({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: 'bot@example.com', pass: 'smtp-password' },
      logger: false,
      debug: false,
    });
    expect(smtp.sendMail).toHaveBeenCalledWith({
      from: 'bot@example.com',
      to: 'recipient@example.com',
      subject: 'Hello',
      text: 'Plain body',
      html: '<p>Plain body</p>',
      cc: 'copy@example.com',
      bcc: 'blind@example.com',
    });
  });

  it('verifies IMAP and SMTP connections independently', async () => {
    const imap = createFakeImap({ search: async () => [] });
    const smtp = createFakeSmtp();
    const { connector } = makeConnector({ imap, smtp });

    await expect(connector.verifyConnection()).resolves.toEqual({ imap: true, smtp: true });
    expect(imap.connect).toHaveBeenCalledTimes(1);
    expect(imap.logout).toHaveBeenCalledTimes(1);
    expect(smtp.verify).toHaveBeenCalledTimes(1);
  });

  it('redacts credentials from IMAP errors in polling and verification', async () => {
    const password = 'super-secret-password-42';
    const authBlob = Buffer.from(`\0bot@example.com\0${password}`, 'utf8').toString('base64');
    const imap = createFakeImap({
      search: async () => [],
      connectError: new Error(`AUTH failed for ${password} with ${authBlob}`),
    });
    const { connector } = makeConnector({
      passwords: { 'vault-imap': password, 'vault-smtp': 'smtp-password' },
      imap,
      smtp: createFakeSmtp(),
    });

    let pollError: unknown;
    try {
      await connector.pollOnce();
    } catch (error) {
      pollError = error;
    }
    expect(pollError).toBeInstanceOf(Error);
    const pollMessage = (pollError as Error).message;
    expect(pollMessage).toContain('[REDACTED]');
    expect(pollMessage).not.toContain(password);
    expect(pollMessage).not.toContain(authBlob);

    const verifyResult = await connector.verifyConnection();
    expect(verifyResult.imap).toBe(false);
    expect(verifyResult.smtp).toBe(true);
    expect(verifyResult.detail).toContain('imap:');
    expect(verifyResult.detail).toContain('[REDACTED]');
    expect(verifyResult.detail).not.toContain(password);
    expect(verifyResult.detail).not.toContain(authBlob);
  });

  it('redacts credentials from SMTP errors and helper values', async () => {
    const password = 'smtp-secret-password-99';
    const authBlob = Buffer.from(`\0bot@example.com\0${password}`, 'utf8').toString('base64');
    const smtp = createFakeSmtp({
      sendMail: async () => {
        throw new Error(`SMTP send failed: ${password} / ${authBlob}`);
      },
      verify: async () => {
        throw new Error(`SMTP verify failed: ${password}`);
      },
    });
    const { connector } = makeConnector({
      passwords: { 'vault-imap': 'imap-password', 'vault-smtp': password },
      smtp,
    });

    let sendError: unknown;
    try {
      await connector.sendEmail({ to: 'a@b.test', subject: 'Hi', bodyText: 'Body' });
    } catch (error) {
      sendError = error;
    }
    expect(sendError).toBeInstanceOf(Error);
    const message = (sendError as Error).message;
    expect(message).toContain('[REDACTED]');
    expect(message).not.toContain(password);
    expect(message).not.toContain(authBlob);

    const verifyResult = await connector.verifyConnection();
    expect(verifyResult).toEqual({
      imap: true,
      smtp: false,
      detail: expect.stringContaining('smtp:'),
    });
    expect(verifyResult.detail).toContain('[REDACTED]');
    expect(verifyResult.detail).not.toContain(password);

    expect(redactSecrets(`x ${password} y`, [password])).toBe('x [REDACTED] y');
  });
});
