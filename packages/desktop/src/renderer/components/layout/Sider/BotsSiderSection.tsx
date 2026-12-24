/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { Bot } from '@/common/types/bot';
import BotEditModal from '@renderer/pages/bots/BotEditModal';
import { getBotStatusMeta, sortBotsForSider } from '@renderer/pages/bots/components/botPresets';
import { useBotList } from '@renderer/pages/bots/hooks/useBotList';
import { blurActiveElement } from '@renderer/utils/ui/focus';
import { cleanupSiderTooltips } from '@renderer/utils/ui/siderTooltip';
import { Dropdown, Menu, Message, Modal, Tooltip } from '@arco-design/web-react';
import { DeleteOne, EditOne, MoreOne, Plus, Pushpin, Right } from '@icon-park/react';
import classNames from 'classnames';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

type SiderTooltipProps = React.ComponentProps<typeof Tooltip>;

type BotsSiderSectionProps = {
  collapsed: boolean;
  pathname: string;
  siderTooltipProps: Partial<SiderTooltipProps>;
  onSessionClick?: () => void;
};

const BotsSiderSection: React.FC<BotsSiderSectionProps> = ({
  collapsed,
  pathname,
  siderTooltipProps,
  onSessionClick,
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { bots, mutate: refreshBots } = useBotList();

  const [createVisible, setCreateVisible] = useState(false);
  const [editBot, setEditBot] = useState<Bot | null>(null);
  const [expanded, setExpanded] = useState<boolean>(() => localStorage.getItem('bots-section-expanded') !== 'false');

  useEffect(() => {
    localStorage.setItem('bots-section-expanded', String(expanded));
  }, [expanded]);

  const sortedBots = useMemo(() => sortBotsForSider(bots), [bots]);

  const handleBotClick = useCallback(
    (botId: string) => {
      cleanupSiderTooltips();
      blurActiveElement();
      Promise.resolve(navigate(`/bot/${botId}`)).catch(console.error);
      if (onSessionClick) onSessionClick();
    },
    [navigate, onSessionClick]
  );

  const handleTogglePin = useCallback(
    async (bot: Bot) => {
      try {
        await ipcBridge.bots.update.invoke({ id: bot.id, pinned: !bot.pinned });
        await refreshBots();
      } catch (error) {
        console.error('Failed to update bot:', error);
        Message.error(t('bots.page.actionFailed'));
      }
    },
    [refreshBots, t]
  );

  const handleDelete = useCallback(
    (bot: Bot) => {
      Modal.confirm({
        title: t('bots.sider.deleteTitle'),
        content: t('bots.sider.deleteConfirm', { name: bot.name }),
        okText: t('common.delete'),
        cancelText: t('common.cancel'),
        okButtonProps: { status: 'danger' },
        onOk: async () => {
          try {
            await ipcBridge.bots.delete.invoke({ id: bot.id });
            await refreshBots();
            Message.success(t('bots.sider.deleteSuccess'));
            if (pathname.startsWith(`/bot/${bot.id}`)) {
              void navigate('/guid');
            }
          } catch (error) {
            console.error('Failed to delete bot:', error);
            Message.error(t('bots.sider.deleteFailed'));
            throw error;
          }
        },
      });
    },
    [navigate, pathname, refreshBots, t]
  );

  const renderMenu = (bot: Bot) => (
    <Menu
      onClickMenuItem={(key) => {
        if (key === 'pin') void handleTogglePin(bot);
        else if (key === 'edit') setEditBot(bot);
        else if (key === 'delete') handleDelete(bot);
      }}
    >
      <Menu.Item key='pin'>
        <div className='flex items-center gap-8px'>
          <Pushpin theme='outline' size='14' />
          <span>{bot.pinned ? t('bots.sider.unpin') : t('bots.sider.pin')}</span>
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
    <>
      {collapsed ? (
        sortedBots.length > 0 && (
          <div className='shrink-0 flex flex-col gap-2px' data-testid='bots-sider-collapsed'>
            {sortedBots.map((bot) => {
              const isActive = pathname.startsWith(`/bot/${bot.id}`);
              const meta = getBotStatusMeta(bot.status);
              return (
                <Tooltip key={bot.id} {...siderTooltipProps} content={bot.name} position='right'>
                  <div
                    data-testid={`collapsed-bot-item-${bot.id}`}
                    className={classNames(
                      'relative w-full h-40px flex items-center justify-center cursor-pointer transition-colors rd-8px',
                      isActive ? '!bg-active' : 'hover:bg-fill-3 active:bg-fill-4',
                      bot.hidden && 'opacity-60'
                    )}
                    onClick={() => handleBotClick(bot.id)}
                  >
                    <span className='relative flex items-center justify-center size-28px'>
                      <span className='flex size-26px items-center justify-center rounded-full bg-fill-3 text-14px leading-none'>
                        {bot.emoji}
                      </span>
                      <span
                        data-testid={`collapsed-bot-presence-${bot.id}`}
                        className={classNames(
                          'absolute -bottom-1px -end-1px size-8px rounded-full border-2 border-solid border-[var(--color-bg-base)]',
                          meta.dotClass
                        )}
                      />
                    </span>
                  </div>
                </Tooltip>
              );
            })}
          </div>
        )
      ) : (
        <div className='shrink-0 flex flex-col gap-2px' data-testid='bots-sider-section'>
          <div
            className='group/label sider-section-label flex items-center px-12px h-28px select-none sticky top-0 z-10 mt-8px cursor-pointer'
            data-testid='bots-section-toggle'
            onClick={() => setExpanded((value) => !value)}
          >
            <span className='text-14px text-t-tertiary sider-section-title group-hover/label:text-t-primary transition-colors font-[500] leading-none'>
              {t('bots.sider.title')}
            </span>
            <span className='ms-2px flex items-center justify-center opacity-0 group-hover/label:opacity-100 transition-opacity text-t-tertiary shrink-0'>
              <Right
                theme='outline'
                size={12}
                className={classNames('transition-transform duration-150', { 'rotate-90': expanded })}
              />
            </span>
            <Tooltip content={t('bots.sider.newBot')} position='top'>
              <div
                data-testid='bots-create-btn'
                className='ms-auto -me-4px size-20px rd-4px flex items-center justify-center hover:bg-fill-4 transition-all shrink-0 cursor-pointer text-t-secondary hover:text-t-primary'
                onClick={(event) => {
                  event.stopPropagation();
                  setCreateVisible(true);
                }}
              >
                <Plus
                  theme='outline'
                  size='14'
                  fill='currentColor'
                  className='block leading-none'
                  style={{ lineHeight: 0 }}
                />
              </div>
            </Tooltip>
          </div>
          {expanded &&
            sortedBots.map((bot) => {
              const isActive = pathname.startsWith(`/bot/${bot.id}`);
              const meta = getBotStatusMeta(bot.status);
              return (
                <div key={bot.id} className='relative group'>
                  <div
                    data-testid={`bot-sider-item-${bot.id}`}
                    className={classNames(
                      'min-h-40px rd-8px flex items-center gap-8px ps-10px pe-8px py-4px cursor-pointer transition-colors min-w-0',
                      isActive ? '!bg-fill-3' : 'hover:bg-fill-3',
                      bot.hidden && 'opacity-60'
                    )}
                    onClick={() => handleBotClick(bot.id)}
                  >
                    <span className='relative shrink-0 size-28px'>
                      <span className='flex size-28px items-center justify-center rounded-full bg-fill-3 text-15px leading-none'>
                        {bot.emoji}
                      </span>
                      <span
                        data-testid={`bot-presence-${bot.id}`}
                        className={classNames(
                          'absolute -bottom-1px -end-1px size-8px rounded-full border-2 border-solid border-[var(--color-bg-base)]',
                          meta.dotClass
                        )}
                      />
                    </span>
                    <div className='min-w-0 flex-1'>
                      <div className='flex min-w-0 items-center gap-4px'>
                        {bot.pinned && <Pushpin theme='outline' size='12' className='shrink-0 text-t-tertiary' />}
                        <span className='truncate text-14px font-[500] leading-20px text-t-primary'>{bot.name}</span>
                      </div>
                      {bot.label && <div className='truncate text-12px leading-16px text-t-tertiary'>{bot.label}</div>}
                    </div>
                    <Dropdown
                      droplist={renderMenu(bot)}
                      trigger='click'
                      position='br'
                      getPopupContainer={() => document.body}
                    >
                      <span
                        data-testid={`bot-sider-menu-trigger-${bot.id}`}
                        className='hidden group-hover:flex items-center justify-center size-20px rd-4px cursor-pointer transition-colors text-t-secondary hover:text-t-primary'
                        onClick={(event) => event.stopPropagation()}
                      >
                        <MoreOne theme='outline' size='14' fill='currentColor' className='block leading-none' />
                      </span>
                    </Dropdown>
                  </div>
                </div>
              );
            })}
        </div>
      )}
      <BotEditModal
        visible={createVisible}
        bot={null}
        onClose={() => setCreateVisible(false)}
        onSaved={(bot) => {
          setCreateVisible(false);
          void refreshBots();
          Promise.resolve(navigate(`/bot/${bot.id}`)).catch(console.error);
        }}
      />
      <BotEditModal
        visible={Boolean(editBot)}
        bot={editBot}
        onClose={() => setEditBot(null)}
        onSaved={() => {
          setEditBot(null);
          void refreshBots();
        }}
      />
    </>
  );
};

export default BotsSiderSection;
