/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import React from 'react';

import DocumentTitle, { titleForPath } from '@/renderer/components/layout/DocumentTitle';

describe('titleForPath', () => {
  it('always returns the app name', () => {
    expect(titleForPath('/guid')).toBe('AionUi');
    expect(titleForPath('/conversation/abc')).toBe('AionUi');
    expect(titleForPath('/settings/agent')).toBe('AionUi');
  });
});

describe('DocumentTitle', () => {
  it('sets document.title to AionUi', () => {
    document.title = 'AionUi - stale title';
    render(
      <MemoryRouter initialEntries={['/guid']}>
        <DocumentTitle />
      </MemoryRouter>
    );
    expect(document.title).toBe('AionUi');
  });
});
