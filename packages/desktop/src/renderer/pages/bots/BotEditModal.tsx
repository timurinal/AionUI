/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { Bot } from '@/common/types/bot';
import { WorkspaceFolderSelect } from '@/renderer/components/workspace';
import { useModelProviderList } from '@/renderer/hooks/agent/useModelProviderList';
import { Button, Form, Input, Message, Modal, Select } from '@arco-design/web-react';
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BOT_EMOJI_PRESETS } from './components/botPresets';

type BotEditModalProps = {
  visible: boolean;
  bot?: Bot | null;
  onClose: () => void;
  onSaved: (bot: Bot) => void;
};

const BotEditModal: React.FC<BotEditModalProps> = ({ visible, bot, onClose, onSaved }) => {
  const { t } = useTranslation();
  const { providers, getAvailableModels } = useModelProviderList();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string>(BOT_EMOJI_PRESETS[0]);
  const [label, setLabel] = useState('');
  const [goal, setGoal] = useState('');
  const [modelId, setModelId] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isEdit = Boolean(bot);

  useEffect(() => {
    if (!visible) return;
    setName(bot?.name ?? '');
    setEmoji(bot?.emoji || BOT_EMOJI_PRESETS[0]);
    setLabel(bot?.label ?? '');
    setGoal(bot?.goal ?? '');
    setModelId(bot?.model_id ?? '');
    setWorkspace(bot?.workspace ?? '');
  }, [bot, visible]);

  const emojiOptions = useMemo(() => {
    const presets: string[] = [...BOT_EMOJI_PRESETS];
    if (emoji && !presets.includes(emoji)) return [emoji, ...presets];
    return presets;
  }, [emoji]);

  const modelGroups = useMemo(
    () =>
      providers
        .map((provider) => ({
          key: provider.id || provider.platform || provider.name,
          label: provider.name || provider.platform || provider.id,
          models: getAvailableModels(provider),
        }))
        .filter((group) => group.models.length > 0),
    [getAvailableModels, providers]
  );

  const extraModel = useMemo(() => {
    const stored = bot?.model_id;
    if (!stored) return undefined;
    const known = new Set(modelGroups.flatMap((group) => group.models));
    return known.has(stored) ? undefined : stored;
  }, [bot?.model_id, modelGroups]);

  const resetForm = () => {
    setName('');
    setEmoji(BOT_EMOJI_PRESETS[0]);
    setLabel('');
    setGoal('');
    setModelId('');
    setWorkspace('');
    setSubmitting(false);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    const trimmedGoal = goal.trim();
    if (!trimmedName) {
      Message.warning(t('bots.edit.nameRequired'));
      return;
    }
    if (!trimmedGoal) {
      Message.warning(t('bots.edit.goalRequired'));
      return;
    }

    setSubmitting(true);
    try {
      const nextEmoji = emoji || BOT_EMOJI_PRESETS[0];
      const trimmedLabel = label.trim();
      const trimmedModel = modelId.trim();
      const trimmedWorkspace = workspace.trim();
      let saved: Bot;
      if (bot) {
        const updates: { id: string } & Partial<Bot> = {
          id: bot.id,
          name: trimmedName,
          emoji: nextEmoji,
          label: trimmedLabel,
          goal: trimmedGoal,
        };
        if (trimmedModel !== (bot.model_id ?? '')) {
          updates.model_id = trimmedModel;
        }
        if (trimmedWorkspace !== (bot.workspace ?? '')) {
          updates.workspace = trimmedWorkspace;
        }
        saved = await ipcBridge.bots.update.invoke(updates);
        Message.success(t('bots.edit.updateSuccess'));
      } else {
        saved = await ipcBridge.bots.create.invoke({
          name: trimmedName,
          emoji: nextEmoji,
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
          goal: trimmedGoal,
          ...(trimmedModel ? { model_id: trimmedModel } : {}),
          ...(trimmedWorkspace ? { workspace: trimmedWorkspace } : {}),
        });
        Message.success(t('bots.edit.createSuccess'));
      }
      onSaved(saved);
      resetForm();
    } catch (error) {
      console.error('Failed to save bot:', error);
      Message.error(t(bot ? 'bots.edit.updateFailed' : 'bots.edit.createFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={isEdit ? t('bots.edit.editTitle') : t('bots.edit.createTitle')}
      visible={visible}
      onOk={() => {
        void handleSubmit();
      }}
      onCancel={handleClose}
      okText={isEdit ? t('bots.edit.save') : t('bots.edit.create')}
      cancelText={t('bots.edit.cancel')}
      confirmLoading={submitting}
      alignCenter
      getPopupContainer={() => document.body}
      style={{ width: 520, borderRadius: '12px' }}
    >
      <Form layout='vertical' onSubmit={(event) => event.preventDefault()}>
        <Form.Item label={t('bots.edit.nameLabel')} required>
          <Input
            data-testid='bot-edit-name'
            value={name}
            onChange={setName}
            placeholder={t('bots.edit.namePlaceholder')}
            maxLength={80}
          />
        </Form.Item>
        <Form.Item label={t('bots.edit.emojiLabel')} required>
          <div className='grid grid-cols-8 gap-6px' data-testid='bot-edit-emoji-grid'>
            {emojiOptions.map((preset) => (
              <Button
                key={preset}
                data-testid={`bot-edit-emoji-${preset}`}
                type={preset === emoji ? 'primary' : 'secondary'}
                shape='circle'
                size='small'
                onClick={() => setEmoji(preset)}
              >
                {preset}
              </Button>
            ))}
          </div>
        </Form.Item>
        <Form.Item label={t('bots.edit.labelLabel')}>
          <Input
            data-testid='bot-edit-label'
            value={label}
            onChange={setLabel}
            placeholder={t('bots.edit.labelPlaceholder')}
            maxLength={60}
          />
        </Form.Item>
        <Form.Item label={t('bots.edit.goalLabel')} required>
          <Input.TextArea
            data-testid='bot-edit-goal'
            value={goal}
            onChange={setGoal}
            placeholder={t('bots.edit.goalPlaceholder')}
            autoSize={{ minRows: 3, maxRows: 8 }}
            maxLength={2000}
          />
        </Form.Item>
        <Form.Item label={t('bots.edit.modelLabel')}>
          <Select
            data-testid='bot-edit-model'
            value={modelId}
            onChange={(value) => setModelId(typeof value === 'string' ? value : '')}
            className='w-full'
          >
            <Select.Option value=''>{t('bots.edit.modelDefault')}</Select.Option>
            {modelGroups.map((group) => (
              <Select.OptGroup key={group.key} label={group.label}>
                {group.models.map((model) => (
                  <Select.Option key={`${group.key}-${model}`} value={model}>
                    {model}
                  </Select.Option>
                ))}
              </Select.OptGroup>
            ))}
            {extraModel && <Select.Option value={extraModel}>{extraModel}</Select.Option>}
          </Select>
        </Form.Item>
        <Form.Item label={t('bots.edit.workspaceLabel')}>
          <WorkspaceFolderSelect
            value={workspace}
            onChange={setWorkspace}
            placeholder={t('bots.edit.workspacePlaceholder')}
            recentLabel={t('bots.edit.workspaceRecent')}
            chooseDifferentLabel={t('bots.edit.workspaceChooseDifferent')}
            triggerTestId='bot-edit-workspace-trigger'
            menuTestId='bot-edit-workspace-menu'
          />
          <div className='mt-4px text-11px text-t-tertiary'>{t('bots.edit.workspaceHint')}</div>
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default BotEditModal;
