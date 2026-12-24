/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { Button, Input } from '@arco-design/web-react';
import { SendOne } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';

type BotComposerProps = {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  sending?: boolean;
  placeholder: string;
};

const BotComposer: React.FC<BotComposerProps> = ({ value, onChange, onSend, sending = false, placeholder }) => {
  const { t } = useTranslation();
  const canSend = value.trim().length > 0 && !sending;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Keep IME composition (e.g. Chinese/Japanese input) from sending prematurely.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  return (
    <div className='shrink-0 border-t border-solid border-[var(--color-border-2)] bg-base px-16px py-12px'>
      <div className='mx-auto flex w-full max-w-800px items-end gap-8px'>
        <Input.TextArea
          data-testid='bot-composer-input'
          value={value}
          onChange={onChange}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          autoSize={{ minRows: 1, maxRows: 6 }}
          className='flex-1'
        />
        <Button
          data-testid='bot-composer-send'
          type='primary'
          shape='circle'
          icon={<SendOne theme='outline' size='16' fill='currentColor' />}
          aria-label={t('bots.page.send')}
          disabled={!canSend}
          loading={sending}
          onClick={() => {
            if (canSend) onSend();
          }}
        />
      </div>
    </div>
  );
};

export default BotComposer;
