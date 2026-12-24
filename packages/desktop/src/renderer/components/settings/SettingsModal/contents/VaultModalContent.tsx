/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import AionScrollArea from '@/renderer/components/base/AionScrollArea';
import { formatDateTime } from '@/renderer/services/i18n/format';
import { useSettingsViewMode } from '@/renderer/components/settings/SettingsModal/settingsViewContext';
import { Button, Form, Input, Message, Modal, Select, Spin, Tooltip } from '@arco-design/web-react';
import { AddressBook, BankCard, Copy, DeleteOne, EditTwo, Key, Lock, Plus } from '@icon-park/react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

type VaultItemKind = 'login' | 'secret' | 'card' | 'contact';
type VaultFields = Record<string, string>;

type VaultItem = {
  id: string;
  kind: VaultItemKind;
  label: string;
  hint?: string;
  createdAt: number;
  updatedAt: number;
};

type VaultFieldKey =
  | 'url'
  | 'username'
  | 'password'
  | 'value'
  | 'number'
  | 'expiry'
  | 'cvv'
  | 'name'
  | 'address'
  | 'phone'
  | 'email';

type VaultFieldDef = {
  key: VaultFieldKey;
  secret?: boolean;
};

const VAULT_KINDS: VaultItemKind[] = ['login', 'secret', 'card', 'contact'];

const VAULT_KIND_LABEL_KEYS: Record<VaultItemKind, string> = {
  login: 'settings.vault.kind.login',
  secret: 'settings.vault.kind.secret',
  card: 'settings.vault.kind.card',
  contact: 'settings.vault.kind.contact',
};

const VAULT_FIELD_LABEL_KEYS: Record<VaultFieldKey, string> = {
  url: 'settings.vault.fields.url',
  username: 'settings.vault.fields.username',
  password: 'settings.vault.fields.password',
  value: 'settings.vault.fields.value',
  number: 'settings.vault.fields.number',
  expiry: 'settings.vault.fields.expiry',
  cvv: 'settings.vault.fields.cvv',
  name: 'settings.vault.fields.name',
  address: 'settings.vault.fields.address',
  phone: 'settings.vault.fields.phone',
  email: 'settings.vault.fields.email',
};

const VAULT_KIND_FIELDS: Record<VaultItemKind, VaultFieldDef[]> = {
  login: [{ key: 'url' }, { key: 'username' }, { key: 'password', secret: true }],
  secret: [{ key: 'value', secret: true }],
  card: [{ key: 'number' }, { key: 'expiry' }, { key: 'cvv', secret: true }, { key: 'name' }],
  contact: [{ key: 'name' }, { key: 'address' }, { key: 'phone' }, { key: 'email' }],
};

const REVEAL_AUTO_CLOSE_MS = 30_000;

const renderKindIcon = (kind: VaultItemKind) => {
  switch (kind) {
    case 'login':
      return <Key theme='outline' size='16' />;
    case 'secret':
      return <Lock theme='outline' size='16' />;
    case 'card':
      return <BankCard theme='outline' size='16' />;
    case 'contact':
      return <AddressBook theme='outline' size='16' />;
  }
};

const VaultModalContent: React.FC = () => {
  const { t, i18n } = useTranslation();
  const viewMode = useSettingsViewMode();
  const isPageMode = viewMode === 'page';

  const [items, setItems] = useState<VaultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [formVisible, setFormVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<VaultItem | null>(null);
  const [formKind, setFormKind] = useState<VaultItemKind>('login');
  const [formLabel, setFormLabel] = useState('');
  const [formHint, setFormHint] = useState('');
  const [formFields, setFormFields] = useState<VaultFields>({});
  const [submitting, setSubmitting] = useState(false);
  const [loadingFieldsForId, setLoadingFieldsForId] = useState<string | null>(null);
  const [revealVisible, setRevealVisible] = useState(false);
  const [revealItem, setRevealItem] = useState<VaultItem | null>(null);
  const [revealFields, setRevealFields] = useState<VaultFields | null>(null);
  const [revealValuesVisible, setRevealValuesVisible] = useState(false);
  const revealTimerRef = useRef<number | null>(null);

  const loadItems = useCallback(async () => {
    try {
      const list = await ipcBridge.bots.listVaultItems.invoke();
      setItems(Array.isArray(list) ? list : []);
    } catch (error) {
      console.error('Failed to load vault items:', error);
      Message.error(t('settings.vault.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadItems();
    const unsubscribe = ipcBridge.bots.vaultChanged.on(() => {
      void loadItems();
    });
    return () => unsubscribe();
  }, [loadItems]);

  const clearRevealTimer = useCallback(() => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  }, []);

  const closeReveal = useCallback(() => {
    clearRevealTimer();
    setRevealVisible(false);
    setRevealItem(null);
    setRevealFields(null);
    setRevealValuesVisible(false);
  }, [clearRevealTimer]);

  useEffect(() => () => clearRevealTimer(), [clearRevealTimer]);

  const openReveal = useCallback(
    (item: VaultItem, fields: VaultFields) => {
      const normalized: VaultFields = {};
      for (const [key, value] of Object.entries(fields)) {
        if (typeof value === 'string') normalized[key] = value;
      }
      clearRevealTimer();
      setRevealItem(item);
      setRevealFields(normalized);
      setRevealValuesVisible(false);
      setRevealVisible(true);
      revealTimerRef.current = window.setTimeout(() => {
        closeReveal();
      }, REVEAL_AUTO_CLOSE_MS);
    },
    [clearRevealTimer, closeReveal]
  );

  const resetForm = useCallback(() => {
    setEditingItem(null);
    setFormKind('login');
    setFormLabel('');
    setFormHint('');
    setFormFields({});
  }, []);

  const openCreate = useCallback(() => {
    resetForm();
    setFormVisible(true);
  }, [resetForm]);

  const handleEdit = useCallback(
    async (item: VaultItem) => {
      if (loadingFieldsForId) return;
      setLoadingFieldsForId(item.id);
      try {
        const fields = await ipcBridge.bots.revealVaultItem.invoke({ id: item.id });
        const normalized: VaultFields = {};
        if (fields && typeof fields === 'object') {
          for (const [key, value] of Object.entries(fields)) {
            if (typeof value === 'string') normalized[key] = value;
          }
        }
        setEditingItem(item);
        setFormKind(item.kind);
        setFormLabel(item.label);
        setFormHint(item.hint ?? '');
        setFormFields(normalized);
        setFormVisible(true);
      } catch (error) {
        console.error('Failed to load vault item fields:', error);
        Message.error(t('settings.vault.loadItemFailed'));
      } finally {
        setLoadingFieldsForId(null);
      }
    },
    [loadingFieldsForId, t]
  );

  const handleSave = useCallback(async () => {
    const label = formLabel.trim();
    if (!label) {
      Message.warning(t('settings.vault.labelRequired'));
      return;
    }
    const hint = formHint.trim();
    const fields: VaultFields = {};
    for (const field of VAULT_KIND_FIELDS[formKind]) {
      fields[field.key] = formFields[field.key] ?? '';
    }
    setSubmitting(true);
    try {
      if (editingItem) {
        await ipcBridge.bots.updateVaultItem.invoke({
          id: editingItem.id,
          label,
          hint: hint ? hint : null,
          fields,
        });
        Message.success(t('settings.vault.updateSuccess'));
      } else {
        await ipcBridge.bots.createVaultItem.invoke({
          kind: formKind,
          label,
          ...(hint ? { hint } : {}),
          fields,
        });
        Message.success(t('settings.vault.createSuccess'));
      }
      setFormVisible(false);
      resetForm();
      await loadItems();
    } catch (error) {
      console.error('Failed to save vault item:', error);
      Message.error(t('settings.vault.saveFailed'));
    } finally {
      setSubmitting(false);
    }
  }, [editingItem, formFields, formHint, formKind, formLabel, loadItems, resetForm, t]);

  const handleDelete = useCallback(
    (item: VaultItem) => {
      Modal.confirm({
        title: t('settings.vault.deleteTitle'),
        content: t('settings.vault.deleteConfirm', { label: item.label }),
        okText: t('common.delete'),
        cancelText: t('common.cancel'),
        okButtonProps: { status: 'danger' },
        alignCenter: true,
        style: { borderRadius: '12px' },
        getPopupContainer: () => document.body,
        onOk: async () => {
          try {
            await ipcBridge.bots.deleteVaultItem.invoke({ id: item.id });
            Message.success(t('settings.vault.deleteSuccess'));
            await loadItems();
          } catch (error) {
            console.error('Failed to delete vault item:', error);
            Message.error(t('settings.vault.deleteFailed'));
          }
        },
      });
    },
    [loadItems, t]
  );

  const handleReveal = useCallback(
    (item: VaultItem) => {
      Modal.confirm({
        title: t('settings.vault.revealTitle'),
        content: t('settings.vault.revealConfirm', { label: item.label }),
        okText: t('settings.vault.reveal'),
        cancelText: t('common.cancel'),
        alignCenter: true,
        style: { borderRadius: '12px' },
        getPopupContainer: () => document.body,
        onOk: async () => {
          try {
            const fields = await ipcBridge.bots.revealVaultItem.invoke({ id: item.id });
            openReveal(item, fields ?? {});
          } catch (error) {
            console.error('Failed to reveal vault item:', error);
            Message.error(t('settings.vault.revealFailed'));
          }
        },
      });
    },
    [openReveal, t]
  );

  const handleCopy = useCallback(
    (value: string) => {
      void navigator.clipboard
        .writeText(value)
        .then(() => {
          Message.success(t('common.copySuccess'));
        })
        .catch((error) => {
          console.error('Failed to copy vault value:', error);
          Message.error(t('common.copyFailed'));
        });
    },
    [t]
  );

  const getFieldLabel = useCallback(
    (key: string) => {
      const labelKey = VAULT_FIELD_LABEL_KEYS[key as VaultFieldKey];
      return labelKey ? t(labelKey) : key;
    },
    [t]
  );

  const formatUpdatedAt = useCallback(
    (timestamp: number) =>
      formatDateTime(timestamp, i18n.language, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [i18n.language]
  );

  const currentFieldDefs = useMemo(() => VAULT_KIND_FIELDS[formKind] ?? [], [formKind]);
  const revealEntries = useMemo(() => (revealFields ? Object.entries(revealFields) : []), [revealFields]);

  return (
    <div className='flex h-full w-full flex-col'>
      <AionScrollArea className='flex-1 min-h-0 pb-16px' disableOverflow={isPageMode}>
        <div className='space-y-12px px-[12px] md:px-[28px]'>
          <div className='flex items-start justify-between gap-12px'>
            <div className='min-w-0'>
              <h2 className='m-0 text-20px font-500 text-t-primary'>{t('settings.vault.title')}</h2>
              <p className='mb-0 mt-4px text-13px text-t-secondary leading-relaxed'>
                {t('settings.vault.description')}
              </p>
            </div>
            <Button
              data-testid='vault-new-item'
              type='primary'
              size='small'
              icon={<Plus theme='outline' size='14' />}
              onClick={openCreate}
            >
              {t('settings.vault.newItem')}
            </Button>
          </div>

          {loading ? (
            <div className='flex items-center justify-center py-48px'>
              <Spin />
            </div>
          ) : items.length === 0 ? (
            <div
              data-testid='vault-empty'
              className='flex flex-col items-center justify-center gap-8px rounded-12px border border-solid border-line bg-2 px-16px py-42px'
            >
              <span className='flex size-40px items-center justify-center rounded-full bg-fill-2 text-t-secondary'>
                <Lock theme='outline' size='20' />
              </span>
              <div className='text-14px font-500 text-t-primary'>{t('settings.vault.emptyTitle')}</div>
              <div className='max-w-460px text-center text-12px text-t-secondary leading-relaxed'>
                {t('settings.vault.emptyDescription')}
              </div>
            </div>
          ) : (
            <div className='flex flex-col gap-8px' data-testid='vault-list'>
              {items.map((item) => (
                <div
                  key={item.id}
                  data-testid={`vault-item-${item.id}`}
                  className='flex items-center gap-12px rounded-12px border border-solid border-line bg-2 px-12px py-10px'
                >
                  <span className='flex size-34px shrink-0 items-center justify-center rounded-full bg-fill-2 text-t-secondary'>
                    {renderKindIcon(item.kind)}
                  </span>
                  <div className='min-w-0 flex-1'>
                    <div className='flex min-w-0 items-center gap-8px'>
                      <span className='truncate text-14px font-500 text-t-primary'>{item.label}</span>
                      <span className='shrink-0 rounded-full bg-fill-2 px-8px py-1px text-11px text-t-secondary'>
                        {t(VAULT_KIND_LABEL_KEYS[item.kind])}
                      </span>
                    </div>
                    {item.hint ? <div className='mt-2px truncate text-12px text-t-secondary'>{item.hint}</div> : null}
                    <div className='mt-2px text-11px text-t-tertiary'>
                      {t('settings.vault.updatedAt', { time: formatUpdatedAt(item.updatedAt) })}
                    </div>
                  </div>
                  <div className='flex shrink-0 items-center gap-4px'>
                    <Button
                      data-testid={`vault-edit-${item.id}`}
                      type='text'
                      size='small'
                      loading={loadingFieldsForId === item.id}
                      icon={<EditTwo theme='outline' size='14' />}
                      onClick={() => void handleEdit(item)}
                    >
                      {t('settings.vault.edit')}
                    </Button>
                    <Button
                      data-testid={`vault-reveal-${item.id}`}
                      type='text'
                      size='small'
                      onClick={() => handleReveal(item)}
                    >
                      {t('settings.vault.reveal')}
                    </Button>
                    <Button
                      data-testid={`vault-delete-${item.id}`}
                      type='text'
                      size='small'
                      status='danger'
                      icon={<DeleteOne theme='outline' size='14' />}
                      onClick={() => handleDelete(item)}
                    >
                      {t('settings.vault.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </AionScrollArea>

      <Modal
        title={editingItem ? t('settings.vault.editTitle') : t('settings.vault.createTitle')}
        visible={formVisible}
        onOk={() => void handleSave()}
        onCancel={() => {
          setFormVisible(false);
          resetForm();
        }}
        okText={editingItem ? t('common.save') : t('common.create')}
        cancelText={t('common.cancel')}
        confirmLoading={submitting}
        alignCenter
        getPopupContainer={() => document.body}
        style={{ width: 520, borderRadius: '12px' }}
      >
        <Form layout='vertical'>
          <Form.Item label={t('settings.vault.kindLabel')} required>
            <Select
              data-testid='vault-form-kind'
              value={formKind}
              disabled={Boolean(editingItem)}
              onChange={(value) => {
                const nextKind = value as VaultItemKind;
                setFormKind(nextKind);
                setFormFields({});
              }}
            >
              {VAULT_KINDS.map((kind) => (
                <Select.Option key={kind} value={kind}>
                  {t(VAULT_KIND_LABEL_KEYS[kind])}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label={t('settings.vault.labelLabel')} required>
            <Input
              data-testid='vault-form-label'
              value={formLabel}
              onChange={setFormLabel}
              placeholder={t('settings.vault.labelPlaceholder')}
              maxLength={120}
            />
          </Form.Item>
          <Form.Item label={t('settings.vault.hintLabel')}>
            <Input
              data-testid='vault-form-hint'
              value={formHint}
              onChange={setFormHint}
              placeholder={t('settings.vault.hintPlaceholder')}
              maxLength={240}
            />
          </Form.Item>
          {currentFieldDefs.map((field) => (
            <Form.Item key={field.key} label={getFieldLabel(field.key)}>
              {field.secret ? (
                <Input.Password
                  data-testid={`vault-form-field-${field.key}`}
                  value={formFields[field.key] ?? ''}
                  onChange={(value) => setFormFields((prev) => ({ ...prev, [field.key]: value }))}
                  placeholder={getFieldLabel(field.key)}
                />
              ) : (
                <Input
                  data-testid={`vault-form-field-${field.key}`}
                  value={formFields[field.key] ?? ''}
                  onChange={(value) => setFormFields((prev) => ({ ...prev, [field.key]: value }))}
                  placeholder={getFieldLabel(field.key)}
                />
              )}
            </Form.Item>
          ))}
        </Form>
      </Modal>

      <Modal
        title={t('settings.vault.revealTitle')}
        visible={revealVisible}
        onCancel={closeReveal}
        footer={null}
        alignCenter
        getPopupContainer={() => document.body}
        style={{ width: 520, borderRadius: '12px' }}
      >
        {revealEntries.length === 0 ? (
          <div className='py-16px text-13px text-t-secondary'>{t('settings.vault.revealEmpty')}</div>
        ) : (
          <div className='flex flex-col gap-10px'>
            {revealItem ? (
              <div data-testid='vault-reveal-label' className='text-13px font-500 text-t-primary'>
                {revealItem.label}
              </div>
            ) : null}
            <div className='flex items-center justify-between gap-8px'>
              <span className='text-12px text-t-tertiary'>{t('settings.vault.revealAutoClose')}</span>
              <Button
                data-testid='vault-reveal-toggle'
                size='mini'
                type='secondary'
                onClick={() => setRevealValuesVisible((prev) => !prev)}
              >
                {revealValuesVisible ? t('settings.vault.hideValues') : t('settings.vault.showValues')}
              </Button>
            </div>
            {revealEntries.map(([key, value]) => (
              <div key={key} className='rounded-8px border border-solid border-line bg-fill-1 px-10px py-8px'>
                <div className='text-12px text-t-secondary'>{getFieldLabel(key)}</div>
                <div className='mt-2px flex items-center gap-8px'>
                  <span
                    data-testid={`vault-reveal-value-${key}`}
                    className='min-w-0 flex-1 break-all font-mono text-13px text-t-primary'
                  >
                    {revealValuesVisible ? value : '••••••••'}
                  </span>
                  <Tooltip content={t('common.copy')}>
                    <Button
                      data-testid={`vault-reveal-copy-${key}`}
                      type='text'
                      size='mini'
                      icon={<Copy theme='outline' size='14' />}
                      onClick={() => handleCopy(value)}
                    />
                  </Tooltip>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default VaultModalContent;
