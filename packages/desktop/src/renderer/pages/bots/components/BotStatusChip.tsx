/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { BotStatus } from '@/common/types/bot';
import classNames from 'classnames';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { BOT_STATUS_LABEL_KEYS, getBotStatusMeta } from './botPresets';

type BotStatusChipProps = {
  status: BotStatus;
  className?: string;
};

const BotStatusChip: React.FC<BotStatusChipProps> = ({ status, className }) => {
  const { t } = useTranslation();
  const meta = getBotStatusMeta(status);
  const labelKey = BOT_STATUS_LABEL_KEYS[status] ?? BOT_STATUS_LABEL_KEYS.idle;

  return (
    <span
      data-testid='bot-status-chip'
      data-status={status}
      className={classNames(
        'inline-flex shrink-0 items-center gap-4px rounded-full px-8px h-20px text-11px font-500 leading-none',
        meta.chipClass,
        className
      )}
    >
      <span className={classNames('size-6px rounded-full', meta.dotClass)} />
      {t(labelKey)}
    </span>
  );
};

export default BotStatusChip;
