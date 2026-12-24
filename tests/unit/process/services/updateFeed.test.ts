/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { describe, expect, it } from 'vitest';
import { buildGitHubFeedOptions, UPDATE_FEED_OWNER, UPDATE_FEED_REPO } from '@/process/services/updateFeed';

describe('GitHub update feed options', () => {
  it('builds an electron-updater GitHub provider pointed at the fork releases', () => {
    const options = buildGitHubFeedOptions();

    expect(options).toEqual({
      provider: 'github',
      owner: 'timurinal',
      repo: 'AionUI',
    });
    expect(options.owner).toBe(UPDATE_FEED_OWNER);
    expect(options.repo).toBe(UPDATE_FEED_REPO);
  });
});
