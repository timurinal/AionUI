/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { Button, Checkbox, Input, Message } from '@arco-design/web-react';
import { CheckOne, CloseOne, Lock } from '@icon-park/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type SecureFormStatus = 'pending' | 'stored' | 'denied';

export type SecureFormMeta = {
  alias: string;
  reason: string;
  status: SecureFormStatus;
};

type SecureFormCardProps = {
  messageId: string;
  meta: SecureFormMeta;
  onRefresh?: () => void | Promise<void>;
};

const CREDENTIAL_ALIAS_PATTERN =
  /(mail|email|login|log[-_ ]?in|sign[-_ ]?in|account|username|password|github|gitlab|google|microsoft|office|dropbox|slack|账号|邮箱|登录|密码|メール|ログイン|パスワード)/i;

export const usesCredentialFields = (alias: string): boolean => CREDENTIAL_ALIAS_PATTERN.test(alias);

const SecureFormCard: React.FC<SecureFormCardProps> = ({ messageId, meta, onRefresh }) => {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState('');
  const [saveToVault, setSaveToVault] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [localStatus, setLocalStatus] = useState<SecureFormStatus | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    setUsername('');
    setPassword('');
    setSecret('');
    setSaveToVault(true);
    setLocalStatus(null);
    setSubmitting(false);
    submittingRef.current = false;
  }, [messageId]);

  const credentialsMode = usesCredentialFields(meta.alias);
  const status: SecureFormStatus = meta.status === 'pending' ? (localStatus ?? 'pending') : meta.status;

  const handleSubmit = useCallback(async () => {
    if (status !== 'pending' || submittingRef.current) return;

    let fields: Record<string, string>;
    if (credentialsMode) {
      if (!username.trim() || password.length === 0) {
        Message.warning(t('bots.secureForm.required'));
        return;
      }
      fields = { username: username.trim(), password };
    } else {
      if (secret.length === 0) {
        Message.warning(t('bots.secureForm.required'));
        return;
      }
      fields = { value: secret };
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await ipcBridge.bots.submitSecureForm.invoke({ messageId, fields, saveToVault });
      setUsername('');
      setPassword('');
      setSecret('');
      setLocalStatus('stored');
      try {
        await onRefresh?.();
      } catch (refreshError) {
        console.error('Failed to refresh bot messages after secure form submit:', refreshError);
      }
    } catch (error) {
      console.error('Failed to submit secure form:', error);
      Message.error(t('bots.secureForm.submitFailed'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [credentialsMode, messageId, onRefresh, password, saveToVault, secret, status, t, username]);

  if (status === 'stored') {
    return (
      <div
        data-testid={`bot-secure-form-${messageId}`}
        data-status='stored'
        className='flex w-full max-w-560px items-center gap-8px rounded-10px border border-solid border-line bg-1 px-12px py-8px text-13px text-success'
      >
        <CheckOne theme='outline' size='16' />
        <span className='font-500'>{t('bots.secureForm.stored')}</span>
        {meta.alias ? <span className='min-w-0 truncate text-12px text-t-tertiary'>· {meta.alias}</span> : null}
      </div>
    );
  }

  if (status === 'denied') {
    return (
      <div
        data-testid={`bot-secure-form-${messageId}`}
        data-status='denied'
        className='flex w-full max-w-560px flex-col gap-2px rounded-10px border border-solid border-line bg-fill-1 px-12px py-8px text-12px text-t-tertiary'
      >
        <div className='flex items-center gap-6px'>
          <CloseOne theme='outline' size='14' />
          <span className='font-500'>{t('bots.secureForm.denied')}</span>
        </div>
        <div>{t('bots.secureForm.deniedNote')}</div>
      </div>
    );
  }

  return (
    <div
      data-testid={`bot-secure-form-${messageId}`}
      data-status='pending'
      className='w-full max-w-560px rounded-12px border border-solid border-line bg-1 p-14px'
    >
      <div className='flex items-start gap-10px'>
        <span className='flex size-32px shrink-0 items-center justify-center rounded-full bg-primary-light-1 text-primary'>
          <Lock theme='outline' size='16' />
        </span>
        <div className='min-w-0 flex-1'>
          <div className='flex flex-wrap items-center gap-8px'>
            <span className='text-14px font-600 text-t-primary'>{t('bots.secureForm.title')}</span>
            {meta.alias ? (
              <span
                data-testid={`bot-secure-form-alias-${messageId}`}
                className='rounded-full bg-fill-2 px-8px py-2px text-11px text-t-secondary'
              >
                {t('bots.secureForm.aliasLabel')}: {meta.alias}
              </span>
            ) : null}
          </div>
          <p className='mb-0 mt-4px text-13px text-t-secondary leading-relaxed'>
            {meta.reason || t('bots.secureForm.subtitle')}
          </p>
        </div>
      </div>

      <div className='mt-12px flex flex-col gap-10px'>
        {credentialsMode ? (
          <>
            <div className='flex flex-col gap-4px'>
              <span className='text-12px text-t-secondary'>{t('bots.secureForm.usernameLabel')}</span>
              <Input
                data-testid={`bot-secure-form-username-${messageId}`}
                value={username}
                onChange={setUsername}
                placeholder={t('bots.secureForm.usernamePlaceholder')}
                disabled={submitting}
                autoComplete='off'
              />
            </div>
            <div className='flex flex-col gap-4px'>
              <span className='text-12px text-t-secondary'>{t('bots.secureForm.passwordLabel')}</span>
              <Input.Password
                data-testid={`bot-secure-form-password-${messageId}`}
                value={password}
                onChange={setPassword}
                placeholder={t('bots.secureForm.passwordPlaceholder')}
                disabled={submitting}
                autoComplete='off'
              />
            </div>
          </>
        ) : (
          <div className='flex flex-col gap-4px'>
            <span className='text-12px text-t-secondary'>{t('bots.secureForm.secretLabel')}</span>
            <Input.Password
              data-testid={`bot-secure-form-secret-${messageId}`}
              value={secret}
              onChange={setSecret}
              placeholder={t('bots.secureForm.secretPlaceholder')}
              disabled={submitting}
              autoComplete='off'
            />
          </div>
        )}

        <Checkbox
          data-testid={`bot-secure-form-save-${messageId}`}
          checked={saveToVault}
          onChange={(checked) => setSaveToVault(Boolean(checked))}
          disabled={submitting}
        >
          {t('bots.secureForm.saveToVault')}
        </Checkbox>

        <div className='flex justify-end'>
          <Button
            data-testid={`bot-secure-form-submit-${messageId}`}
            type='primary'
            size='small'
            loading={submitting}
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? t('bots.secureForm.submitting') : t('bots.secureForm.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default SecureFormCard;
