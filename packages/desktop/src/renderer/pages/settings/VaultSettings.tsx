/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import VaultModalContent from '@/renderer/components/settings/SettingsModal/contents/VaultModalContent';
import React from 'react';
import SettingsPageWrapper from './components/SettingsPageWrapper';

const VaultSettings: React.FC = () => {
  return (
    <SettingsPageWrapper>
      <VaultModalContent />
    </SettingsPageWrapper>
  );
};

export default VaultSettings;
