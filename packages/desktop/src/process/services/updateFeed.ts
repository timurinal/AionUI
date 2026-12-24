/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export const UPDATE_FEED_OWNER = 'timurinal';
export const UPDATE_FEED_REPO = 'AionUI';

export type GitHubFeedOptions = {
  provider: 'github';
  owner: string;
  repo: string;
};

export function buildGitHubFeedOptions(): GitHubFeedOptions {
  return {
    provider: 'github',
    owner: UPDATE_FEED_OWNER,
    repo: UPDATE_FEED_REPO,
  };
}
