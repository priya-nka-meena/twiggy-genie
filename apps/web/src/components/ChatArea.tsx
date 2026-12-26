'use client';

import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { UiMessage } from '../lib/chat';
import { MarkdownText } from './MarkdownText';
import { ToolResultView } from './ToolResultView';

const EXAMPLE_PROMPTS = [
  'Find vegetarian dosas near me',
  'Show paneer tikka from a top-rated restaurant',
  'What is in my cart?',
  'Recommend a light dinner under ₹400'
];

function statusLabel(status: string): string {
  switch (status) {
    case 'ok':
      return 'done';
    case 'error':
      return 'failed';
    case 'blocked':
      return 'needs approval';
    case 'rejected':
      return 'rejected';
    case 'recorded':
      return 'used';
    default:
      return status;
  }
}

function MessageBubble({
  message,
  onApproveOrder,
  orderActionDisabled
}: {
  message: UiMessage;
  onApproveOrder?: (previewId: string) => Promise<void>;
  orderActionDisabled?: boolean;
}) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-6 shadow-sm md:max-w-[75%] ${
          isUser
            ? 'bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-orange-500/20'
            : 'border border-zinc-200 bg-white text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100'
        }`}
      >
        {message.text &&
          (isUser ? (
            <div className="whitespace-pre-wrap break-words">{message.text}</div>
          ) : (
            <MarkdownText text={message.text} />
          ))}
        {message.toolCalls.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.toolCalls.map((call, index) => (
              <span
                key={`${call.name}-${index}`}
                className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
              >
                {call.name.replace(/_/g, ' ')} • {statusLabel(call.status)}
              </span>
            ))}
          </div>
        )}
        {message.toolResults.length > 0 && (
          <div className="mt-3 space-y-2">
            {message.toolResults.map((result, index) => (
              <ToolResultView
                key={`${result.name}-${index}`}
                result={result}
                onApproveOrder={onApproveOrder}
                orderActionDisabled={orderActionDisabled}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="flex justify-start">
      <div className="flex items-center gap-1 rounded-2xl border border-zinc-200 bg-white px-4 py-3 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className="h-2 w-2 animate-bounce rounded-full bg-orange-500"
            style={{ animationDelay: `${dot * 120}ms` }}
          />
        ))}
        <span className="ml-2 text-sm text-zinc-500 dark:text-zinc-400">Genie is thinking…</span>
      </div>
    </div>
  );
}

interface ChatAreaProps {
  title: string;
  messages: UiMessage[];
  messagesLoading: boolean;
  messagesError: string | null;
  onRetryLoad: () => void;
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onExample: (prompt: string) => void;
  onApproveOrder: (previewId: string) => Promise<void>;
  sending: boolean;
  sendError: string | null;
  onOpenSidebar: () => void;
}

export function ChatArea({
  title,
  messages,
  messagesLoading,
  messagesError,
  onRetryLoad,
  input,
  onInputChange,
  onSend,
  onExample,
  onApproveOrder,
  sending,
  sendError,
  onOpenSidebar
}: ChatAreaProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, sending]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  };

  const showWelcome = !messagesLoading && !messagesError && messages.length === 0 && !sending;

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col bg-gradient-to-b from-orange-50/60 via-white to-rose-50/40 dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-900">
      <header className="flex items-center gap-3 border-b border-zinc-200 bg-white/80 px-4 py-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/80 md:px-6">
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label="Open conversations"
          className="rounded-xl border border-zinc-300 p-2 text-zinc-600 transition hover:bg-zinc-100 md:hidden dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
        >
          ☰
        </button>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-50">{title}</div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Ask for food, carts, previews, or order help</div>
        </div>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {messagesLoading ? (
            <div className="space-y-4">
              {[0, 1, 2].map((item) => (
                <div key={item} className={`h-16 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-900 ${item % 2 ? 'ml-auto w-2/3' : 'w-3/4'}`} />
              ))}
            </div>
          ) : messagesError ? (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <div className="font-medium">Couldn’t load this conversation.</div>
              <div className="mt-1">{messagesError}</div>
              <button
                type="button"
                onClick={onRetryLoad}
                className="mt-3 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700"
              >
                Try again
              </button>
            </div>
          ) : showWelcome ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-orange-500 to-rose-500 text-3xl text-white shadow-xl shadow-orange-500/30">
                🍽️
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">What are you craving?</h2>
              <p className="mt-2 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
                Twiggy Genie can search restaurants, check menus, manage your cart, and prepare order previews. Orders still need your explicit approval.
              </p>
              <div className="mt-6 grid w-full max-w-xl gap-2 sm:grid-cols-2">
                {EXAMPLE_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => onExample(prompt)}
                    className="rounded-2xl border border-zinc-200 bg-white/80 px-4 py-3 text-left text-sm text-zinc-700 shadow-sm transition hover:border-orange-300 hover:bg-orange-50 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:border-orange-800 dark:hover:bg-orange-950/30"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  onApproveOrder={onApproveOrder}
                  orderActionDisabled={sending}
                />
              ))}
              {sending && <TypingIndicator />}
            </>
          )}
        </div>
      </div>

      <div className="border-t border-zinc-200 bg-white/90 px-4 py-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90 md:px-8">
        <div className="mx-auto max-w-3xl">
          {sendError && (
            <div role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              {sendError}
            </div>
          )}
          <div className="flex items-end gap-3 rounded-2xl border border-zinc-300 bg-white p-2 shadow-sm transition focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/30 dark:border-zinc-700 dark:bg-zinc-900">
            <textarea
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder="Ask for food, check your cart, or plan dinner…"
              aria-label="Message Twiggy Genie"
              disabled={sending}
              className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2 text-sm text-zinc-900 outline-none placeholder:text-zinc-400 disabled:opacity-60 dark:text-zinc-50"
            />
            <button
              type="button"
              onClick={onSend}
              disabled={sending || !input.trim()}
              aria-label="Send message"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? '…' : '➤'}
            </button>
          </div>
          <div className="mt-2 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
            Enter to send • Shift+Enter for a new line • Orders require explicit approval
          </div>
        </div>
      </div>
    </section>
  );
}
