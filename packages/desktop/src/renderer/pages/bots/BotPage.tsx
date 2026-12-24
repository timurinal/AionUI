/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ipcBridge } from '@/common';
import type { Bot, BotMessage } from '@/common/types/bot';
import { Button, Message, Modal, Spin } from '@arco-design/web-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import BotComposer from './BotComposer';
import BotEditModal from './BotEditModal';
import BotHeader from './BotHeader';
import BotMessageList from './BotMessageList';
import BotEmailModal from './components/BotEmailModal';
import SchedulesModal from './components/SchedulesModal';
import { isBotWorking } from './components/botPresets';
import { useBotList } from './hooks/useBotList';

const BotPage: React.FC = () => {
  const { botId = '' } = useParams<{ botId: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { bots, isLoading, mutate: mutateBots } = useBotList();
  const bot = useMemo(() => bots.find((item) => item.id === botId), [bots, botId]);

  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<BotMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [emailVisible, setEmailVisible] = useState(false);
  const [schedulesVisible, setSchedulesVisible] = useState(false);

  const loadMessages = useCallback(async () => {
    if (!botId) return;
    try {
      const list = await ipcBridge.bots.getMessages.invoke({ botId });
      setMessages(Array.isArray(list) ? list : []);
    } catch (error) {
      console.error('Failed to load bot messages:', error);
    } finally {
      setMessagesLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    setMessages([]);
    setOptimisticMessages([]);
    setMessagesLoading(true);
    setDraft('');
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    const unsubscribe = ipcBridge.bots.messagesChanged.on((event) => {
      if (event.botId === botId) {
        void loadMessages();
      }
    });
    return unsubscribe;
  }, [botId, loadMessages]);

  const visibleMessages = useMemo(
    () => [...messages, ...optimisticMessages].sort((a, b) => a.created_at - b.created_at),
    [messages, optimisticMessages]
  );

  const handleSend = useCallback(async () => {
    const content = draft.trim();
    if (!content || sending || !bot) return;
    const tempId = `optimistic-${Date.now()}`;
    const optimisticMessage: BotMessage = {
      id: tempId,
      bot_id: bot.id,
      role: 'user',
      content,
      created_at: Date.now(),
    };
    setOptimisticMessages((prev) => [...prev, optimisticMessage]);
    setDraft('');
    setSending(true);
    try {
      await ipcBridge.bots.sendMessage.invoke({ botId: bot.id, content });
      await loadMessages();
    } catch (error) {
      console.error('Failed to send bot message:', error);
      Message.error(t('bots.page.sendFailed'));
      setDraft(content);
    } finally {
      setOptimisticMessages((prev) => prev.filter((message) => message.id !== tempId));
      setSending(false);
    }
  }, [bot, draft, loadMessages, sending, t]);

  const handleUpdate = useCallback(
    async (updates: Partial<Bot>, successMessage?: string) => {
      if (!bot) return;
      try {
        await ipcBridge.bots.update.invoke({ id: bot.id, ...updates });
        await mutateBots();
        if (successMessage) Message.success(successMessage);
      } catch (error) {
        console.error('Failed to update bot:', error);
        Message.error(t('bots.page.actionFailed'));
      }
    },
    [bot, mutateBots, t]
  );

  const handleLabelChange = useCallback(
    async (label: string) => {
      await handleUpdate({ label }, t('bots.page.labelSaved'));
    },
    [handleUpdate, t]
  );

  const handleTogglePin = useCallback(() => {
    if (!bot) return;
    void handleUpdate({ pinned: !bot.pinned }, bot.pinned ? t('bots.page.unpinSuccess') : t('bots.page.pinSuccess'));
  }, [bot, handleUpdate, t]);

  const handleToggleHidden = useCallback(() => {
    if (!bot) return;
    void handleUpdate({ hidden: !bot.hidden }, bot.hidden ? t('bots.page.showSuccess') : t('bots.page.hideSuccess'));
  }, [bot, handleUpdate, t]);

  const handleDelete = useCallback(() => {
    if (!bot) return;
    Modal.confirm({
      title: t('bots.sider.deleteTitle'),
      content: t('bots.sider.deleteConfirm', { name: bot.name }),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okButtonProps: { status: 'danger' },
      onOk: async () => {
        try {
          await ipcBridge.bots.delete.invoke({ id: bot.id });
          await mutateBots();
          Message.success(t('bots.sider.deleteSuccess'));
          void navigate('/guid');
        } catch (error) {
          console.error('Failed to delete bot:', error);
          Message.error(t('bots.sider.deleteFailed'));
          throw error;
        }
      },
    });
  }, [bot, mutateBots, navigate, t]);

  if (isLoading && !bot) {
    return (
      <div className='size-full flex items-center justify-center'>
        <Spin loading />
      </div>
    );
  }

  if (!bot) {
    return (
      <div className='size-full flex flex-col items-center justify-center gap-12px' data-testid='bot-page-not-found'>
        <span className='text-14px text-t-secondary'>{t('bots.page.notFound')}</span>
        <Button
          type='primary'
          onClick={() => {
            void navigate('/guid');
          }}
        >
          {t('bots.page.backHome')}
        </Button>
      </div>
    );
  }

  const working = isBotWorking(bot.status);

  return (
    <div className='size-full flex flex-col bg-base' data-testid='bot-page'>
      <BotHeader
        bot={bot}
        onLabelChange={handleLabelChange}
        onTogglePin={handleTogglePin}
        onToggleHidden={handleToggleHidden}
        onEdit={() => setEditVisible(true)}
        onDelete={handleDelete}
        onConnectEmail={() => setEmailVisible(true)}
        onOpenSchedules={() => setSchedulesVisible(true)}
      />
      {messagesLoading ? (
        <div className='flex flex-1 items-center justify-center'>
          <Spin loading />
        </div>
      ) : (
        <BotMessageList
          messages={visibleMessages}
          bots={bots}
          working={working}
          thinking={bot.status === 'thinking'}
          onRefreshMessages={loadMessages}
        />
      )}
      <BotComposer
        value={draft}
        onChange={setDraft}
        onSend={() => {
          void handleSend();
        }}
        sending={sending}
        placeholder={t('bots.page.inputPlaceholder', { name: bot.name })}
      />
      <BotEditModal
        visible={editVisible}
        bot={bot}
        onClose={() => setEditVisible(false)}
        onSaved={() => {
          setEditVisible(false);
          void mutateBots();
        }}
      />
      <BotEmailModal visible={emailVisible} botId={bot.id} onClose={() => setEmailVisible(false)} />
      <SchedulesModal visible={schedulesVisible} botId={bot.id} onClose={() => setSchedulesVisible(false)} />
    </div>
  );
};

export default BotPage;
