'use client';

import type { ConversationSummary } from '../lib/api';

interface SidebarProps {
  conversations: ConversationSummary[];
  activeId: string | null;
  loading: boolean;
  userName: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onOpenProfile: () => void;
  onLogout: () => void;
}

function formatWhen(value: string | null): string {
  if (!value) {
    return 'No messages yet';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function Sidebar({
  conversations,
  activeId,
  loading,
  userName,
  mobileOpen,
  onCloseMobile,
  onNewChat,
  onSelect,
  onOpenProfile,
  onLogout
}: SidebarProps) {
  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close conversations"
          onClick={onCloseMobile}
          className="fixed inset-0 z-30 bg-zinc-950/50 md:hidden"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-zinc-200 bg-white transition-transform duration-200 dark:border-zinc-800 dark:bg-zinc-950 md:static md:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 border-b border-zinc-200 px-5 py-5 dark:border-zinc-800">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-lg text-white shadow-md shadow-orange-500/30">
            🍽️
          </div>
          <div className="min-w-0">
            <div className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-50">Twiggy Genie</div>
            <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">Food ordering, safely</div>
          </div>
        </div>

        <div className="p-4">
          <button
            type="button"
            onClick={onNewChat}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600"
          >
            <span aria-hidden="true">＋</span>
            New chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 pb-4">
          <div className="px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
            Conversations
          </div>
          {loading ? (
            <div className="space-y-2 px-2">
              {[0, 1, 2].map((item) => (
                <div key={item} className="h-14 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />
              ))}
            </div>
          ) : conversations.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
              No conversations yet. Start a new chat to order food.
            </div>
          ) : (
            <ul className="space-y-1">
              {conversations.map((conversation) => {
                const active = conversation.id === activeId;
                return (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(conversation.id)}
                      className={`w-full rounded-xl px-3 py-2.5 text-left transition ${
                        active
                          ? 'bg-orange-50 text-orange-900 ring-1 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-100 dark:ring-orange-900/60'
                          : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900'
                      }`}
                    >
                      <div className="truncate text-sm font-medium">{conversation.title ?? 'Untitled chat'}</div>
                      <div className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {formatWhen(conversation.last_message_at)}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-zinc-200 p-4 dark:border-zinc-800">
          <div className="mb-3 truncate text-sm text-zinc-600 dark:text-zinc-300">{userName}</div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onOpenProfile}
              className="flex-1 rounded-xl border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
            >
              Profile
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="flex-1 rounded-xl border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
            >
              Log out
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
