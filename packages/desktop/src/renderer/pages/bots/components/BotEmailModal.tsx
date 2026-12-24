/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import { Button, Collapse, Form, Input, InputNumber, Message, Modal, Spin, Switch } from '@arco-design/web-react';
import { CheckOne, CloseOne } from '@icon-park/react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

type BotEmailModalProps = {
  visible: boolean;
  botId: string;
  onClose: () => void;
};

type EmailConfigInput = {
  enabled: boolean;
  imap: { host: string; port: number; secure: boolean; user: string };
  smtp: { host: string; port: number; secure: boolean; user: string };
  pollIntervalSec: number;
  triggerPrompt?: string;
};

type EmailTestResult = {
  imap: boolean;
  smtp: boolean;
  detail?: string;
};

const DEFAULT_IMAP_PORT = 993;
const DEFAULT_SMTP_PORT = 465;
const DEFAULT_POLL_INTERVAL_SEC = 60;

const BotEmailModal: React.FC<BotEmailModalProps> = ({ visible, botId, onClose }) => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [hasSavedConfig, setHasSavedConfig] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<EmailTestResult | null>(null);

  const [imapHost, setImapHost] = useState('');
  const [imapPort, setImapPort] = useState<number | undefined>(DEFAULT_IMAP_PORT);
  const [imapSecure, setImapSecure] = useState(true);
  const [imapUser, setImapUser] = useState('');
  const [imapPassword, setImapPassword] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState<number | undefined>(DEFAULT_SMTP_PORT);
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [pollIntervalSec, setPollIntervalSec] = useState<number | undefined>(DEFAULT_POLL_INTERVAL_SEC);
  const [triggerPrompt, setTriggerPrompt] = useState('');

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;

    const resetState = () => {
      setLoading(true);
      setSaving(false);
      setTesting(false);
      setHasSavedConfig(false);
      setLastError(null);
      setTestResult(null);
      setImapHost('');
      setImapPort(DEFAULT_IMAP_PORT);
      setImapSecure(true);
      setImapUser('');
      setImapPassword('');
      setSmtpHost('');
      setSmtpPort(DEFAULT_SMTP_PORT);
      setSmtpSecure(true);
      setSmtpUser('');
      setSmtpPassword('');
      setPollIntervalSec(DEFAULT_POLL_INTERVAL_SEC);
      setTriggerPrompt('');
    };

    const loadConfig = async () => {
      resetState();
      try {
        const config = await ipcBridge.bots.getEmailConfig.invoke({ botId });
        if (cancelled) return;
        if (config) {
          setHasSavedConfig(true);
          setImapHost(config.imap.host ?? '');
          setImapPort(config.imap.port ?? DEFAULT_IMAP_PORT);
          setImapSecure(Boolean(config.imap.secure));
          setImapUser(config.imap.user ?? '');
          setSmtpHost(config.smtp.host ?? '');
          setSmtpPort(config.smtp.port ?? DEFAULT_SMTP_PORT);
          setSmtpSecure(Boolean(config.smtp.secure));
          setSmtpUser(config.smtp.user ?? '');
          setPollIntervalSec(config.pollIntervalSec ?? DEFAULT_POLL_INTERVAL_SEC);
          setTriggerPrompt(config.triggerPrompt ?? '');
          setLastError(config.lastError ?? null);
        }
      } catch (error) {
        console.error('Failed to load bot email config:', error);
        if (!cancelled) {
          Message.error(t('bots.email.loadFailed'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadConfig();
    return () => {
      cancelled = true;
    };
  }, [botId, t, visible]);

  const buildRequest = useCallback(() => {
    const hostImap = imapHost.trim();
    const hostSmtp = smtpHost.trim();
    const userImap = imapUser.trim();
    const userSmtp = smtpUser.trim();

    if (
      !hostImap ||
      !hostSmtp ||
      !userImap ||
      !userSmtp ||
      typeof imapPort !== 'number' ||
      !Number.isFinite(imapPort) ||
      imapPort <= 0 ||
      typeof smtpPort !== 'number' ||
      !Number.isFinite(smtpPort) ||
      smtpPort <= 0
    ) {
      Message.warning(t('bots.email.required'));
      return null;
    }

    if (!hasSavedConfig && (!imapPassword || !smtpPassword)) {
      Message.warning(t('bots.email.passwordRequired'));
      return null;
    }

    const poll =
      typeof pollIntervalSec === 'number' && Number.isFinite(pollIntervalSec) && pollIntervalSec > 0
        ? Math.floor(pollIntervalSec)
        : DEFAULT_POLL_INTERVAL_SEC;

    const config: EmailConfigInput = {
      enabled: true,
      imap: { host: hostImap, port: Math.floor(imapPort), secure: imapSecure, user: userImap },
      smtp: { host: hostSmtp, port: Math.floor(smtpPort), secure: smtpSecure, user: userSmtp },
      pollIntervalSec: poll,
      triggerPrompt: triggerPrompt.trim(),
    };

    return {
      botId,
      config,
      ...(imapPassword ? { imapPassword } : {}),
      ...(smtpPassword ? { smtpPassword } : {}),
    };
  }, [
    botId,
    hasSavedConfig,
    imapHost,
    imapPassword,
    imapPort,
    imapSecure,
    imapUser,
    pollIntervalSec,
    smtpHost,
    smtpPassword,
    smtpPort,
    smtpSecure,
    smtpUser,
    t,
    triggerPrompt,
  ]);

  const handleTest = useCallback(async () => {
    if (testing || saving) return;
    const request = buildRequest();
    if (!request) return;
    setTesting(true);
    try {
      const result = await ipcBridge.bots.setEmailConfig.invoke(request);
      const normalized: EmailTestResult = {
        imap: Boolean(result?.imap),
        smtp: Boolean(result?.smtp),
        ...(result?.detail ? { detail: result.detail } : {}),
      };
      setTestResult(normalized);
      if (normalized.imap && normalized.smtp) {
        setHasSavedConfig(true);
        setImapPassword('');
        setSmtpPassword('');
        Message.success(t('bots.email.testSuccess'));
      } else {
        Message.warning(t('bots.email.testFailed'));
      }
    } catch (error) {
      console.error('Failed to test bot email connection:', error);
      setTestResult(null);
      Message.error(t('bots.email.testFailedMessage'));
    } finally {
      setTesting(false);
    }
  }, [buildRequest, saving, t, testing]);

  const handleSave = useCallback(async () => {
    if (saving || testing) return;
    const request = buildRequest();
    if (!request) return;
    setSaving(true);
    try {
      await ipcBridge.bots.setEmailConfig.invoke(request);
      Message.success(t('bots.email.saved'));
      onClose();
    } catch (error) {
      console.error('Failed to save bot email config:', error);
      Message.error(t('bots.email.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [buildRequest, onClose, saving, t, testing]);

  const renderStatus = (labelKey: string, ok: boolean) => (
    <span className='inline-flex items-center gap-4px'>
      {ok ? (
        <CheckOne theme='outline' size='14' className='text-success' />
      ) : (
        <CloseOne theme='outline' size='14' className='text-danger' />
      )}
      <span>
        {t(labelKey)}: {ok ? t('bots.email.connected') : t('bots.email.failed')}
      </span>
    </span>
  );

  return (
    <Modal
      title={t('bots.email.title')}
      visible={visible}
      onOk={() => void handleSave()}
      onCancel={onClose}
      okText={t('bots.email.save')}
      cancelText={t('bots.email.cancel')}
      confirmLoading={saving}
      closable={!saving && !testing}
      maskClosable={!saving && !testing}
      alignCenter
      getPopupContainer={() => document.body}
      style={{ width: 600, borderRadius: '12px' }}
    >
      {loading ? (
        <div className='flex items-center justify-center py-40px'>
          <Spin />
        </div>
      ) : (
        <Form layout='vertical'>
          <p className='mb-12px mt-0 text-13px text-t-secondary leading-relaxed'>{t('bots.email.description')}</p>

          {lastError ? (
            <div
              data-testid='bot-email-last-error'
              className='mb-12px rounded-8px border border-solid border-danger bg-danger-light-1 px-10px py-8px text-12px text-danger break-words'
            >
              {t('bots.email.lastError', { error: lastError })}
            </div>
          ) : null}

          <div className='mb-4px text-14px font-500 text-t-primary'>{t('bots.email.imapSection')}</div>
          <div className='grid grid-cols-2 gap-x-12px'>
            <Form.Item label={t('bots.email.hostLabel')}>
              <Input
                data-testid='bot-email-imap-host'
                value={imapHost}
                onChange={setImapHost}
                placeholder={t('bots.email.imapHostPlaceholder')}
              />
            </Form.Item>
            <Form.Item label={t('bots.email.portLabel')}>
              <InputNumber
                data-testid='bot-email-imap-port'
                value={imapPort}
                onChange={(value) => setImapPort(typeof value === 'number' ? value : undefined)}
                min={1}
                max={65535}
                precision={0}
                className='w-full'
              />
            </Form.Item>
            <Form.Item label={t('bots.email.userLabel')}>
              <Input data-testid='bot-email-imap-user' value={imapUser} onChange={setImapUser} />
            </Form.Item>
            <Form.Item label={t('bots.email.passwordLabel')}>
              <Input.Password
                data-testid='bot-email-imap-password'
                value={imapPassword}
                onChange={setImapPassword}
                placeholder={t('bots.email.passwordPlaceholder')}
                autoComplete='off'
              />
            </Form.Item>
          </div>
          <Form.Item label={t('bots.email.secureLabel')}>
            <Switch data-testid='bot-email-imap-secure' checked={imapSecure} onChange={setImapSecure} />
          </Form.Item>

          <div className='mb-4px mt-8px border-t border-solid border-line pt-12px text-14px font-500 text-t-primary'>
            {t('bots.email.smtpSection')}
          </div>
          <div className='grid grid-cols-2 gap-x-12px'>
            <Form.Item label={t('bots.email.hostLabel')}>
              <Input
                data-testid='bot-email-smtp-host'
                value={smtpHost}
                onChange={setSmtpHost}
                placeholder={t('bots.email.smtpHostPlaceholder')}
              />
            </Form.Item>
            <Form.Item label={t('bots.email.portLabel')}>
              <InputNumber
                data-testid='bot-email-smtp-port'
                value={smtpPort}
                onChange={(value) => setSmtpPort(typeof value === 'number' ? value : undefined)}
                min={1}
                max={65535}
                precision={0}
                className='w-full'
              />
            </Form.Item>
            <Form.Item label={t('bots.email.userLabel')}>
              <Input data-testid='bot-email-smtp-user' value={smtpUser} onChange={setSmtpUser} />
            </Form.Item>
            <Form.Item label={t('bots.email.passwordLabel')}>
              <Input.Password
                data-testid='bot-email-smtp-password'
                value={smtpPassword}
                onChange={setSmtpPassword}
                placeholder={t('bots.email.passwordPlaceholder')}
                autoComplete='off'
              />
            </Form.Item>
          </div>
          <Form.Item label={t('bots.email.secureLabel')}>
            <Switch data-testid='bot-email-smtp-secure' checked={smtpSecure} onChange={setSmtpSecure} />
          </Form.Item>

          <Form.Item label={t('bots.email.pollIntervalLabel')}>
            <InputNumber
              data-testid='bot-email-poll-interval'
              value={pollIntervalSec}
              onChange={(value) => setPollIntervalSec(typeof value === 'number' ? value : undefined)}
              min={10}
              max={3600}
              precision={0}
              className='w-160px'
            />
          </Form.Item>

          <div className='rounded-8px border border-solid border-line bg-fill-1 px-10px py-8px text-12px text-t-secondary leading-relaxed'>
            {t('bots.email.protonNote')}
          </div>

          <Collapse className='mt-12px' bordered={false}>
            <Collapse.Item name='advanced' header={t('bots.email.advancedLabel')}>
              <div className='mb-6px text-12px text-t-tertiary'>{t('bots.email.triggerPromptHint')}</div>
              <Form.Item label={t('bots.email.triggerPromptLabel')}>
                <Input.TextArea
                  data-testid='bot-email-trigger-prompt'
                  value={triggerPrompt}
                  onChange={setTriggerPrompt}
                  placeholder={t('bots.email.triggerPromptPlaceholder')}
                  autoSize={{ minRows: 2, maxRows: 5 }}
                />
              </Form.Item>
            </Collapse.Item>
          </Collapse>

          {testResult ? (
            <div
              data-testid='bot-email-test-result'
              data-ok={testResult.imap && testResult.smtp ? 'true' : 'false'}
              className='mt-12px flex flex-col gap-4px rounded-8px border border-solid border-line bg-2 px-10px py-8px text-12px text-t-secondary'
            >
              <div className='flex flex-wrap items-center gap-x-16px gap-y-4px'>
                {renderStatus('bots.email.imapLabel', testResult.imap)}
                {renderStatus('bots.email.smtpLabel', testResult.smtp)}
              </div>
              {testResult.detail ? (
                <div className='break-words text-12px text-t-tertiary'>{testResult.detail}</div>
              ) : null}
            </div>
          ) : null}

          <div className='mt-12px'>
            <Button
              data-testid='bot-email-test'
              type='secondary'
              loading={testing}
              disabled={loading || saving || testing}
              onClick={() => void handleTest()}
            >
              {testing ? t('bots.email.testing') : t('bots.email.test')}
            </Button>
          </div>
        </Form>
      )}
    </Modal>
  );
};

export default BotEmailModal;
