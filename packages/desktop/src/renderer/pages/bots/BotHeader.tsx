/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { Bot } from '@/common/types/bot';
import { Button, Dropdown, Input, Menu } from '@arco-design/web-react';
import { Calendar, DeleteOne, EditOne, Mail, MoreOne, PreviewCloseOne, PreviewOpen, Pushpin } from '@icon-park/react';
import classNames from 'classnames';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import BotStatusChip from './components/BotStatusChip';

type BotHeaderProps = {
  bot: Bot;
  onLabelChange: (label: string) => void | Promise<void>;
  onTogglePin: () => void;
  onToggleHidden: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onConnectEmail: () => void;
  onOpenSchedules: () => void;
};

const BotHeader: React.FC<BotHeaderProps> = ({
  bot,
  onLabelChange,
  onTogglePin,
  onToggleHidden,
  onEdit,
  onDelete,
  onConnectEmail,
  onOpenSchedules,
}) => {
  const { t } = useTranslation();
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState(bot.label ?? '');
  const cancelledRef = useRef(false);

  useEffect(() => {
    setEditingLabel(false);
  }, [bot.id]);

  const beginLabelEdit = () => {
    cancelledRef.current = false;
    setLabelDraft(bot.label ?? '');
    setEditingLabel(true);
  };

  const commitLabelEdit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const nextLabel = labelDraft.trim();
    setEditingLabel(false);
    if (nextLabel !== (bot.label ?? '')) {
      void onLabelChange(nextLabel);
    }
  };

  const modelLabel = bot.model_id || t('bots.page.defaultModel');

  const menu = (
    <Menu
      onClickMenuItem={(key) => {
        if (key === 'pin') onTogglePin();
        else if (key === 'hide') onToggleHidden();
        else if (key === 'email') onConnectEmail();
        else if (key === 'schedules') onOpenSchedules();
        else if (key === 'edit') onEdit();
        else if (key === 'delete') onDelete();
      }}
    >
      <Menu.Item key='pin'>
        <div className='flex items-center gap-8px'>
          <Pushpin theme='outline' size='14' />
          <span>{bot.pinned ? t('bots.sider.unpin') : t('bots.sider.pin')}</span>
        </div>
      </Menu.Item>
      <Menu.Item key='hide'>
        <div className='flex items-center gap-8px'>
          {bot.hidden ? <PreviewOpen theme='outline' size='14' /> : <PreviewCloseOne theme='outline' size='14' />}
          <span>{bot.hidden ? t('bots.page.show') : t('bots.page.hide')}</span>
        </div>
      </Menu.Item>
      <Menu.Item key='email'>
        <div className='flex items-center gap-8px'>
          <Mail theme='outline' size='14' />
          <span>{t('bots.email.menuLabel')}</span>
        </div>
      </Menu.Item>
      <Menu.Item key='schedules'>
        <div className='flex items-center gap-8px'>
          <Calendar theme='outline' size='14' />
          <span>{t('bots.schedules.menuLabel')}</span>
        </div>
      </Menu.Item>
      <Menu.Item key='edit'>
        <div className='flex items-center gap-8px'>
          <EditOne theme='outline' size='14' />
          <span>{t('bots.sider.edit')}</span>
        </div>
      </Menu.Item>
      <Menu.Item key='delete'>
        <div className='flex items-center gap-8px text-danger'>
          <DeleteOne theme='outline' size='14' />
          <span>{t('bots.sider.delete')}</span>
        </div>
      </Menu.Item>
    </Menu>
  );

  return (
    <header
      data-testid='bot-page-header'
      className='shrink-0 flex items-center gap-12px border-b border-solid border-[var(--color-border-2)] bg-1 px-20px py-12px'
    >
      <span className='flex size-42px shrink-0 items-center justify-center rounded-full bg-fill-3 text-20px leading-none'>
        {bot.emoji}
      </span>
      <div className='min-w-0 flex-1'>
        <div className='flex min-w-0 items-center gap-8px'>
          <span className='truncate text-16px font-600 text-t-primary' data-testid='bot-page-name'>
            {bot.name}
          </span>
          <BotStatusChip status={bot.status} />
        </div>
        <div className='mt-2px flex min-w-0 items-center gap-6px text-12px text-t-secondary'>
          {editingLabel ? (
            <Input
              autoFocus
              size='mini'
              value={labelDraft}
              onChange={setLabelDraft}
              onPressEnter={commitLabelEdit}
              onBlur={commitLabelEdit}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelledRef.current = true;
                  setEditingLabel(false);
                }
              }}
              placeholder={t('bots.page.labelPlaceholder')}
              className='max-w-180px'
              data-testid='bot-label-input'
            />
          ) : (
            <span
              role='button'
              tabIndex={0}
              data-testid='bot-label-trigger'
              className={classNames(
                'min-w-0 max-w-240px truncate cursor-text rounded-4px px-2px hover:bg-fill-2',
                bot.label ? 'text-t-secondary' : 'text-t-tertiary'
              )}
              onClick={beginLabelEdit}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  beginLabelEdit();
                }
              }}
            >
              {bot.label || t('bots.page.addLabel')}
            </span>
          )}
          <span className='shrink-0 text-t-tertiary'>·</span>
          <span className='min-w-0 truncate text-t-secondary' data-testid='bot-model-line'>
            {modelLabel}
          </span>
          {bot.workspace && (
            <>
              <span className='shrink-0 text-t-tertiary'>·</span>
              <span
                role='button'
                tabIndex={0}
                data-testid='bot-workspace-line'
                title={bot.workspace}
                className='min-w-0 max-w-240px truncate cursor-pointer rounded-4px px-2px text-t-secondary hover:bg-fill-2'
                onClick={onEdit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onEdit();
                  }
                }}
              >
                {t('bots.page.workspaceLine', { path: bot.workspace })}
              </span>
            </>
          )}
        </div>
      </div>
      <Dropdown droplist={menu} trigger='click' position='br' getPopupContainer={() => document.body}>
        <Button
          type='text'
          shape='circle'
          size='small'
          data-testid='bot-header-menu'
          aria-label={t('bots.sider.edit')}
          icon={<MoreOne theme='outline' size='16' fill='currentColor' />}
        />
      </Dropdown>
    </header>
  );
};

export default BotHeader;
