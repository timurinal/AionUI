/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { BotSchedule } from '@/common/types/bot';
import { Button, Input, Message, Modal, Spin, Switch, Tag } from '@arco-design/web-react';
import { DeleteOne, Plus } from '@icon-park/react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { describeCron } from './cronDescription';

type SchedulesModalProps = {
  visible: boolean;
  botId: string;
  onClose: () => void;
};

const SchedulesModal: React.FC<SchedulesModalProps> = ({ visible, botId, onClose }) => {
  const { t, i18n } = useTranslation();
  const [schedules, setSchedules] = useState<BotSchedule[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [cronExpr, setCronExpr] = useState('');
  const [prompt, setPrompt] = useState('');

  const loadSchedules = useCallback(async () => {
    if (!botId) return;
    try {
      const list = await ipcBridge.bots.listSchedules.invoke({ botId });
      setSchedules(Array.isArray(list) ? list : []);
    } catch (error) {
      console.error('Failed to load bot schedules:', error);
      Message.error(t('bots.schedules.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [botId, t]);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    setName('');
    setCronExpr('');
    setPrompt('');
    setSavingId(null);
    void loadSchedules();
    const unsubscribe = ipcBridge.bots.schedulesChanged.on((event) => {
      if (event.botId === botId) {
        void loadSchedules();
      }
    });
    return unsubscribe;
  }, [botId, loadSchedules, visible]);

  const handleCreate = useCallback(async () => {
    if (creating) return;
    const trimmedName = name.trim();
    const trimmedCron = cronExpr.trim();
    const trimmedPrompt = prompt.trim();
    if (!trimmedName || !trimmedCron || !trimmedPrompt) {
      Message.warning(t('bots.schedules.required'));
      return;
    }
    setCreating(true);
    try {
      await ipcBridge.bots.createSchedule.invoke({
        botId,
        name: trimmedName,
        cronExpr: trimmedCron,
        prompt: trimmedPrompt,
      });
      setName('');
      setCronExpr('');
      setPrompt('');
      await loadSchedules();
      Message.success(t('bots.schedules.created'));
    } catch (error) {
      console.error('Failed to create bot schedule:', error);
      Message.error(t('bots.schedules.createFailed'));
    } finally {
      setCreating(false);
    }
  }, [botId, creating, cronExpr, loadSchedules, name, prompt, t]);

  const handleToggle = useCallback(
    async (schedule: BotSchedule, enabled: boolean) => {
      setSavingId(schedule.id);
      try {
        await ipcBridge.bots.updateSchedule.invoke({ id: schedule.id, enabled });
        await loadSchedules();
      } catch (error) {
        console.error('Failed to update bot schedule:', error);
        Message.error(t('bots.schedules.updateFailed'));
      } finally {
        setSavingId(null);
      }
    },
    [loadSchedules, t]
  );

  const handleDelete = useCallback(
    async (scheduleId: string) => {
      setSavingId(scheduleId);
      try {
        await ipcBridge.bots.deleteSchedule.invoke({ id: scheduleId });
        await loadSchedules();
        Message.success(t('bots.schedules.deleted'));
      } catch (error) {
        console.error('Failed to delete bot schedule:', error);
        Message.error(t('bots.schedules.deleteFailed'));
      } finally {
        setSavingId(null);
      }
    },
    [loadSchedules, t]
  );

  const locale = i18n?.language ?? 'en-US';

  return (
    <Modal
      title={t('bots.schedules.title')}
      visible={visible}
      onCancel={onClose}
      footer={null}
      alignCenter
      getPopupContainer={() => document.body}
      style={{ width: 640, borderRadius: '12px' }}
    >
      <div className='flex flex-col gap-12px'>
        <p className='m-0 text-13px text-t-secondary leading-relaxed'>{t('bots.schedules.description')}</p>

        <div className='rounded-10px border border-solid border-line bg-fill-1 p-12px'>
          <div className='mb-8px text-13px font-500 text-t-primary'>{t('bots.schedules.newTitle')}</div>
          <div className='flex flex-col gap-8px'>
            <Input
              data-testid='bot-schedule-name-input'
              value={name}
              onChange={setName}
              placeholder={t('bots.schedules.namePlaceholder')}
            />
            <div>
              <Input
                data-testid='bot-schedule-cron-input'
                value={cronExpr}
                onChange={setCronExpr}
                placeholder={t('bots.schedules.cronPlaceholder')}
              />
              <div className='mt-4px text-11px text-t-tertiary'>{t('bots.schedules.cronHint')}</div>
            </div>
            <Input.TextArea
              data-testid='bot-schedule-prompt-input'
              value={prompt}
              onChange={setPrompt}
              placeholder={t('bots.schedules.promptPlaceholder')}
              autoSize={{ minRows: 2, maxRows: 4 }}
            />
            <div className='flex justify-end'>
              <Button
                data-testid='bot-schedule-add'
                type='primary'
                size='small'
                loading={creating}
                disabled={creating}
                icon={<Plus theme='outline' size='14' />}
                onClick={() => void handleCreate()}
              >
                {t('bots.schedules.add')}
              </Button>
            </div>
          </div>
        </div>

        {loading ? (
          <div className='flex items-center justify-center py-20px'>
            <Spin />
          </div>
        ) : schedules.length === 0 ? (
          <div data-testid='bot-schedules-empty' className='py-20px text-center text-13px text-t-tertiary'>
            {t('bots.schedules.empty')}
          </div>
        ) : (
          <div className='flex max-h-320px flex-col gap-8px overflow-y-auto' data-testid='bot-schedules-list'>
            {schedules.map((schedule) => {
              const nextRunText = schedule.next_run_at ? new Date(schedule.next_run_at).toLocaleString(locale) : '-';
              return (
                <div
                  key={schedule.id}
                  data-testid={`bot-schedule-${schedule.id}`}
                  className='rounded-8px border border-solid border-line bg-1 p-10px'
                >
                  <div className='flex items-start justify-between gap-8px'>
                    <div className='min-w-0 flex-1'>
                      <div className='flex flex-wrap items-center gap-6px'>
                        <span
                          data-testid={`bot-schedule-name-${schedule.id}`}
                          className='truncate text-13px font-500 text-t-primary'
                        >
                          {schedule.name}
                        </span>
                        <Tag size='small'>{schedule.cron_expr}</Tag>
                      </div>
                      <div
                        data-testid={`bot-schedule-human-${schedule.id}`}
                        className='mt-4px text-12px text-t-secondary'
                      >
                        {describeCron(schedule.cron_expr, t, locale)}
                      </div>
                      <div className='mt-2px text-12px text-t-tertiary'>
                        {t('bots.schedules.nextRun', { time: nextRunText })}
                      </div>
                      <div className='mt-4px whitespace-pre-wrap break-words text-12px text-t-secondary'>
                        {schedule.prompt}
                      </div>
                    </div>
                    <div className='flex shrink-0 items-center gap-8px'>
                      <Switch
                        data-testid={`bot-schedule-enabled-${schedule.id}`}
                        size='small'
                        checked={schedule.enabled}
                        loading={savingId === schedule.id}
                        onChange={(checked) => void handleToggle(schedule, checked)}
                      />
                      <Button
                        data-testid={`bot-schedule-delete-${schedule.id}`}
                        size='mini'
                        status='danger'
                        type='text'
                        loading={savingId === schedule.id}
                        aria-label={t('bots.schedules.delete')}
                        icon={<DeleteOne theme='outline' size='14' />}
                        onClick={() => void handleDelete(schedule.id)}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default SchedulesModal;
