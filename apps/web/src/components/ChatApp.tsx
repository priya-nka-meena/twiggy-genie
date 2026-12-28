'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, approveCheckoutPreview, getConversation, listConversations, sendChatTurn, type ChatTurnResponse, type ConversationSummary } from '../lib/api';
import { useAuth } from '../lib/auth';
import { decodeConversationMessages, type UiMessage } from '../lib/chat';
import { ChatArea } from './ChatArea';
import { ProfilePanel } from './ProfilePanel';
import { Sidebar } from './Sidebar';

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return fallback;
}

export function ChatApp() {
  const { token, user, logout } = useAuth();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const authToken = token ?? '';

  const loadConversations = useCallback(async () => {
    if (!authToken) {
      return;
    }
    setConversationsLoading(true);
    try {
      const result = await listConversations(authToken);
      setConversations(result.conversations);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await logout();
        return;
      }
      setConversations([]);
    } finally {
      setConversationsLoading(false);
    }
  }, [authToken, logout]);

  useEffect(() => {
    if (!authToken) {
      return;
    }
    const id = window.setTimeout(() => {
      void loadConversations();
    }, 0);
    return () => window.clearTimeout(id);
  }, [authToken, loadConversations]);

  const selectConversation = useCallback(
    async (id: string) => {
      if (!authToken) {
        return;
      }
      setMobileOpen(false);
      setActiveId(id);
      setMessagesLoading(true);
      setMessagesError(null);
      setSendError(null);
      try {
        const result = await getConversation(authToken, id);
        setMessages(decodeConversationMessages(result.messages));
        setActiveTitle(result.conversation.title);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          await logout();
          return;
        }
        setMessages([]);
        setActiveTitle(null);
        setMessagesError(errorMessage(error, 'Please try again.'));
      } finally {
        setMessagesLoading(false);
      }
    },
    [authToken, logout]
  );

  const startNewChat = useCallback(() => {
    setMobileOpen(false);
    setActiveId(null);
    setActiveTitle(null);
    setMessages([]);
    setMessagesError(null);
    setSendError(null);
  }, []);

  const appendAssistantTurn = useCallback(
    (result: ChatTurnResponse, previousActiveId: string | null) => {
      setMessages((current) => [
        ...current,
        {
          id: `assistant-${result.conversation_id}-${result.persisted_messages ?? Date.now()}`,
          role: 'assistant',
          text: result.text,
          toolCalls: result.tool_calls,
          toolResults: result.tool_results
        }
      ]);
      if (!previousActiveId) {
        setActiveId(result.conversation_id);
        setActiveTitle(null);
      }
      void loadConversations();
    },
    [loadConversations]
  );

  const sendMessage = useCallback(async () => {
    const text = input.trim();
    if (!authToken || !text || sending) {
      return;
    }

    const optimisticId = `user-${Date.now()}`;
    const previousActiveId = activeId;
    setSending(true);
    setSendError(null);
    setInput('');
    setMessages((current) => [
      ...current,
      { id: optimisticId, role: 'user', text, toolCalls: [], toolResults: [] }
    ]);

    try {
      const result = await sendChatTurn(authToken, {
        message: text,
        ...(previousActiveId ? { conversation_id: previousActiveId } : {})
      });
      appendAssistantTurn(result, previousActiveId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await logout();
        return;
      }
      setMessages((current) => current.filter((message) => message.id !== optimisticId));
      setInput(text);
      setSendError(`${errorMessage(error, 'Something went wrong')}. Your message is still in the box—please try again.`);
    } finally {
      setSending(false);
    }
  }, [authToken, input, sending, activeId, appendAssistantTurn, logout]);

  const confirmOrder = useCallback(
    async (previewId: string, highValueAcknowledged: boolean) => {
      if (!authToken || sending) {
        return;
      }
      const confirmationText = 'Confirm and place the order.';
      const optimisticId = `user-${Date.now()}`;
      const previousActiveId = activeId;
      setSending(true);
      setSendError(null);
      setMessages((current) => [
        ...current,
        { id: optimisticId, role: 'user', text: confirmationText, toolCalls: [], toolResults: [] }
      ]);

      try {
        const { approval } = await approveCheckoutPreview(authToken, previewId);
        const result = await sendChatTurn(authToken, {
          message: confirmationText,
          ...(previousActiveId ? { conversation_id: previousActiveId } : {}),
          order_approval: {
            preview_id: previewId,
            approval_id: approval.id,
            ...(highValueAcknowledged ? { high_value_acknowledged: true as const } : {})
          }
        });
        appendAssistantTurn(result, previousActiveId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          await logout();
          return;
        }
        setMessages((current) => current.filter((message) => message.id !== optimisticId));
        throw error;
      } finally {
        setSending(false);
      }
    },
    [authToken, sending, activeId, appendAssistantTurn, logout]
  );

  const onSend = useCallback(() => {
    void sendMessage();
  }, [sendMessage]);

  const onExample = useCallback((prompt: string) => {
    setInput(prompt);
  }, []);

  const retryLoad = useCallback(() => {
    if (activeId) {
      void selectConversation(activeId);
    }
  }, [activeId, selectConversation]);

  const title = activeTitle ?? (activeId ? 'Untitled chat' : 'New chat');

  return (
    <div className="flex h-screen overflow-hidden bg-white dark:bg-zinc-950">
      <Sidebar
        conversations={conversations}
        activeId={activeId}
        loading={conversationsLoading}
        userName={user?.full_name ?? user?.email ?? 'User'}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onNewChat={startNewChat}
        onSelect={(id) => void selectConversation(id)}
        onOpenProfile={() => setProfileOpen(true)}
        onLogout={() => void logout()}
      />
      <ChatArea
        title={title}
        messages={messages}
        messagesLoading={messagesLoading}
        messagesError={messagesError}
        onRetryLoad={retryLoad}
        input={input}
        onInputChange={setInput}
        onSend={onSend}
        onExample={onExample}
        onApproveOrder={confirmOrder}
        sending={sending}
        sendError={sendError}
        onOpenSidebar={() => setMobileOpen(true)}
      />
      <ProfilePanel open={profileOpen} onClose={() => setProfileOpen(false)} />
    </div>
  );
}
