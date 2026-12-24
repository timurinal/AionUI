/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/common/platform/bridge', () => ({
  bridge: {
    buildProvider: vi.fn(() => {
      const handlerMap = new Map<string, Function>();
      return {
        provider: vi.fn((handler: Function) => {
          handlerMap.set('handler', handler);
          return vi.fn();
        }),
        invoke: vi.fn(),
        _getHandler: () => handlerMap.get('handler'),
      };
    }),
    buildEmitter: vi.fn(() => ({
      emit: vi.fn(),
      on: vi.fn(),
    })),
  },
}));

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn(() => '2.1.40'),
    getPath: vi.fn(() => '/test/path'),
    exit: vi.fn(),
    isPackaged: true,
  },
  autoUpdater: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    logger: null,
    autoDownload: false,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    allowDowngrade: false,
    setFeedURL: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    checkForUpdatesAndNotify: vi.fn(),
  },
}));

vi.mock('electron-log', () => ({
  default: {
    transports: { file: { level: 'info' } },
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('@process/services/i18n', () => ({
  default: { t: (key: string) => key },
}));

// The fixtures below are mac-arm64 assets and pickRecommendedAsset reads the
// host platform/arch, so pin the runtime to keep results identical on every CI
// runner (linux/windows x64 would otherwise filter the assets out and pick no
// recommended asset).
import { afterAll, beforeAll } from 'vitest';

const realPlatform = process.platform;
const realArch = process.arch;
beforeAll(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  Object.defineProperty(process, 'arch', { value: 'arm64', configurable: true });
});
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
  Object.defineProperty(process, 'arch', { value: realArch, configurable: true });
});

const makeGitHubReleases = (version: string) => [
  {
    tag_name: `v${version}`,
    name: `v${version}`,
    body: 'changelog body',
    html_url: `https://github.com/timurinal/AionUI/releases/tag/v${version}`,
    prerelease: false,
    draft: false,
    assets: [
      {
        name: `AionUi-${version}-mac-arm64.zip`,
        browser_download_url: `https://github.com/timurinal/AionUI/releases/download/v${version}/AionUi-${version}-mac-arm64.zip`,
        size: 100,
      },
      {
        name: `AionUi-${version}-mac-arm64.dmg`,
        browser_download_url: `https://github.com/timurinal/AionUI/releases/download/v${version}/AionUi-${version}-mac-arm64.dmg`,
        size: 200,
        content_type: 'application/x-apple-diskimage',
      },
    ],
  },
];

const GITHUB_RELEASES = makeGitHubReleases('2.1.45');

const getCheckHandler = async () => {
  vi.resetModules();
  const { initUpdateBridge } = await import('@process/bridge/updateBridge');
  const { ipcBridge } = await import('@/common');
  initUpdateBridge();
  const provider = vi.mocked(ipcBridge.update.check.provider);
  const lastCall = provider.mock.calls.at(-1);
  if (!lastCall) throw new Error('update.check handler not registered');
  return lastCall[0];
};

const stubFetch = (github: () => Promise<Response> | Response) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return github();
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('update.check GitHub release feed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports an update from the fork GitHub release with notes and direct download URL', async () => {
    const fetchMock = stubFetch(() => jsonResponse(GITHUB_RELEASES));
    const handler = await getCheckHandler();
    const res = await handler({});
    expect(res.success).toBe(true);
    expect(res.data?.updateAvailable).toBe(true);
    expect(res.data?.latest?.version).toBe('2.1.45');
    expect(res.data?.latest?.body).toBe('changelog body');
    expect(res.data?.latest?.htmlUrl).toBe('https://github.com/timurinal/AionUI/releases/tag/v2.1.45');
    expect(res.data?.latest?.recommendedAsset?.url).toBe(
      'https://github.com/timurinal/AionUI/releases/download/v2.1.45/AionUi-2.1.45-mac-arm64.dmg'
    );
    expect(fetchMock).toHaveBeenCalledWith('https://api.github.com/repos/timurinal/AionUI/releases', expect.anything());
  });

  it('reports up-to-date when the latest GitHub release equals the current version', async () => {
    stubFetch(() => jsonResponse(makeGitHubReleases('2.1.40')));
    const handler = await getCheckHandler();
    const res = await handler({});
    expect(res.success).toBe(true);
    expect(res.data?.updateAvailable).toBe(false);
  });

  it('ignores draft releases', async () => {
    stubFetch(() => jsonResponse([{ ...GITHUB_RELEASES[0], draft: true }]));
    const handler = await getCheckHandler();
    const res = await handler({});
    expect(res.success).toBe(true);
    expect(res.data?.updateAvailable).toBe(false);
    expect(res.data?.latest).toBeUndefined();
  });

  it('fails the check when the GitHub API request fails', async () => {
    stubFetch(() => new Response('nope', { status: 502 }));
    const handler = await getCheckHandler();
    const res = await handler({});
    expect(res.success).toBe(false);
  });

  it('fails the check when the GitHub API response is not a release list', async () => {
    stubFetch(() => jsonResponse({ message: 'unexpected shape' }));
    const handler = await getCheckHandler();
    const res = await handler({});
    expect(res.success).toBe(false);
  });
});
