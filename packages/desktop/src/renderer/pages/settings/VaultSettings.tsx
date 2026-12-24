/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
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
