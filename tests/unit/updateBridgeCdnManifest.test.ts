/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';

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
    getVersion: vi.fn(() => '1.0.0'),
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

import { afterAll, beforeAll } from 'vitest';
import { mapGitHubReleaseToRelease, type GitHubReleaseApi } from '@process/bridge/updateBridge';

// The fixture below is mac-arm64, and pickRecommendedAsset scores by the host
// platform/arch, so pin the runtime to keep results identical on every CI runner.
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

const SAMPLE_RELEASE: GitHubReleaseApi = {
  tag_name: 'v2.1.45',
  name: 'v2.1.45',
  body: 'release notes',
  html_url: 'https://github.com/timurinal/AionUI/releases/tag/v2.1.45',
  published_at: '2026-07-31T14:45:19.381Z',
  prerelease: false,
  draft: false,
  assets: [
    {
      name: 'AionUi-2.1.45-mac-arm64.zip',
      browser_download_url: 'https://github.com/timurinal/AionUI/releases/download/v2.1.45/AionUi-2.1.45-mac-arm64.zip',
      size: 474779381,
    },
    {
      name: 'AionUi-2.1.45-mac-arm64.dmg',
      browser_download_url: 'https://github.com/timurinal/AionUI/releases/download/v2.1.45/AionUi-2.1.45-mac-arm64.dmg',
      size: 469685641,
      content_type: 'application/x-apple-diskimage',
    },
    {
      name: 'checksums.txt',
      browser_download_url: 'https://github.com/timurinal/AionUI/releases/download/v2.1.45/checksums.txt',
      size: 64,
    },
  ],
};

describe('mapGitHubReleaseToRelease', () => {
  it('maps allowed GitHub assets directly without a CDN rewrite', () => {
    const release = mapGitHubReleaseToRelease(SAMPLE_RELEASE, 'timurinal/AionUI');
    expect(release).not.toBeNull();
    expect(release?.version).toBe('2.1.45');
    expect(release?.tagName).toBe('v2.1.45');
    expect(release?.name).toBe('v2.1.45');
    expect(release?.body).toBe('release notes');
    expect(release?.htmlUrl).toBe('https://github.com/timurinal/AionUI/releases/tag/v2.1.45');
    expect(release?.publishedAt).toBe('2026-07-31T14:45:19.381Z');

    expect(release?.assets.map((asset) => asset.name)).toEqual([
      'AionUi-2.1.45-mac-arm64.zip',
      'AionUi-2.1.45-mac-arm64.dmg',
    ]);
    const dmg = release?.assets.find((asset) => asset.name.endsWith('.dmg'));
    expect(dmg?.url).toBe('https://github.com/timurinal/AionUI/releases/download/v2.1.45/AionUi-2.1.45-mac-arm64.dmg');
    expect(dmg?.fallbackUrl).toBeUndefined();
    expect(dmg?.size).toBe(469685641);
    expect(dmg?.contentType).toBe('application/x-apple-diskimage');
    expect(release?.recommendedAsset?.name).toBe('AionUi-2.1.45-mac-arm64.dmg');
  });

  it('falls back to the fork release tag URL when html_url is empty', () => {
    const release = mapGitHubReleaseToRelease({ ...SAMPLE_RELEASE, html_url: '' }, 'timurinal/AionUI');
    expect(release?.htmlUrl).toBe('https://github.com/timurinal/AionUI/releases/tag/v2.1.45');
  });

  it('returns null when the tag is not valid semver', () => {
    const release = mapGitHubReleaseToRelease({ ...SAMPLE_RELEASE, tag_name: 'not-a-version' }, 'timurinal/AionUI');
    expect(release).toBeNull();
  });
});
