import React, { useState } from 'react';
import {
  BookOpen,
  Brain,
  ChevronDown,
  Loader2,
  Plus,
  Repeat,
  Settings,
  Trash2,
} from 'lucide-react';
import type { LearnerStore, Textbook } from '../../shared/types';
import { summarizeQuestionQueue } from '../../shared/spacedRepetition';

export type NavSection = 'chat' | 'textbooks' | 'state' | 'questions' | 'settings';

interface SidebarProps {
  store: LearnerStore;
  activeSection: NavSection;
  mobileOpen: boolean;
  interpreting: boolean;
  onSelectSection: (section: NavSection) => void;
  onToggleTextbook: (id: string) => void;
  onCreateChat: () => void;
  onSelectChat: (id: string) => void;
  onDeleteChat: (id: string) => void;
  onInterpretSession: () => void;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  store,
  activeSection,
  mobileOpen,
  interpreting,
  onSelectSection,
  onToggleTextbook,
  onCreateChat,
  onSelectChat,
  onDeleteChat,
  onInterpretSession,
  onCloseMobile,
}) => {
  const [textbooksOpen, setTextbooksOpen] = useState(false);
  const activeBooks = store.textbooks.filter((t) => !t.archived);
  const activeTextbookIds = Array.isArray(store.active_textbook_ids)
    ? store.active_textbook_ids
    : store.active_textbook_id
      ? [store.active_textbook_id]
      : [];
  const selectedBooks: Textbook[] = activeBooks.filter((t) => activeTextbookIds.includes(t.id));
  const qSummary = summarizeQuestionQueue(store.questions);
  const threads = Array.isArray(store.chat_threads) ? store.chat_threads : [];

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ReactNode;
    meta?: string;
  }> = [
    {
      id: 'textbooks',
      label: 'Textbooks',
      icon: <BookOpen className="w-4 h-4" />,
      meta: String(activeBooks.length),
    },
    {
      id: 'state',
      label: 'My State',
      icon: <Brain className="w-4 h-4" />,
    },
    {
      id: 'questions',
      label: 'Question List',
      icon: <Repeat className="w-4 h-4" />,
      meta: qSummary.due > 0 ? `${qSummary.due} due` : String(qSummary.total),
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  const handleNav = (id: NavSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  const content = (
    <aside className="flex flex-col h-full w-60 shrink-0 bg-white dark:bg-[#121212] border-r border-neutral-200 dark:border-neutral-800/80">
      {/* Primary Nav */}
      <nav aria-label="Workspace navigation" className="px-3 py-4 space-y-1 shrink-0">
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-black text-white dark:bg-white dark:text-black'
                  : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800/70 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {item.meta && (
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-neutral-200 dark:text-neutral-700' : 'text-neutral-400 dark:text-neutral-500'
                  }`}
                >
                  {item.meta}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Multi-Chat Threads */}
      <div className="flex-1 min-h-0 flex flex-col px-3 py-3 border-t border-neutral-200/80 dark:border-neutral-800/80">
        <div className="flex items-center justify-between px-1 mb-2 shrink-0">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            Chat Sessions
          </span>
          <button
            type="button"
            onClick={() => {
              onCreateChat();
              onCloseMobile();
            }}
            aria-label="New chat"
            className="p-1 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-0.5 pr-0.5">
          {threads.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-neutral-400 dark:text-neutral-500">
              No chats yet
            </p>
          ) : (
            threads.map((thread) => {
              const isSelected = activeSection === 'chat' && store.active_thread_id === thread.id;
              return (
                <div
                  key={thread.id}
                  className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs transition-colors ${
                    isSelected
                      ? 'bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 font-medium'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100/70 dark:hover:bg-neutral-800/50 hover:text-neutral-900 dark:hover:text-neutral-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectChat(thread.id);
                      onCloseMobile();
                    }}
                    className="flex-1 min-w-0 text-left truncate rtl-auto"
                    title={thread.title}
                  >
                    {thread.title || 'New chat'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteChat(thread.id);
                    }}
                    aria-label={`Delete chat ${thread.title || 'New chat'}`}
                    className="p-1 rounded text-neutral-400 hover:text-black dark:hover:text-white opacity-70 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onInterpretSession();
            onCloseMobile();
          }}
          disabled={store.active_chat.length === 0 || interpreting}
          className="mt-2.5 w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 shrink-0 whitespace-nowrap"
        >
          {interpreting && <Loader2 className="w-3 h-3 animate-spin" />}
          <span>{interpreting ? 'Interpreting...' : 'Interpret Session'}</span>
        </button>
      </div>

      {/* Active Textbook Collapsible Picker */}
      <div className="px-3 pt-2.5 pb-3 border-t border-neutral-200/80 dark:border-neutral-800/80 shrink-0">
        <button
          type="button"
          onClick={() => setTextbooksOpen((prev) => !prev)}
          aria-expanded={textbooksOpen}
          aria-controls="sidebar-active-textbooks"
          className="w-full flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800/70 transition-colors"
        >
          <span className="truncate">Active Textbook</span>
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 text-neutral-400 transition-transform duration-150 ${
              textbooksOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {textbooksOpen && (
          <div id="sidebar-active-textbooks" className="mt-1.5">
            {activeBooks.length === 0 ? (
              <p className="px-1.5 py-1 text-xs text-neutral-400 dark:text-neutral-500">No textbooks</p>
            ) : (
              <div className="max-h-40 overflow-y-auto space-y-0.5 pr-0.5">
                {activeBooks.map((tb) => {
                  const isActive = selectedBooks[0]?.id === tb.id;
                  return (
                    <label
                      key={tb.id}
                      className={`flex items-start gap-2 px-1.5 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-neutral-100/90 dark:bg-neutral-800/80 text-neutral-900 dark:text-neutral-100 font-medium'
                          : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100/60 dark:hover:bg-neutral-800/40'
                      }`}
                    >
                      <input
                        type="radio"
                        name="active-textbook"
                        checked={isActive}
                        onChange={() => onToggleTextbook(tb.id)}
                        className="mt-0.5 shrink-0"
                      />
                      <span className="truncate rtl-auto" title={tb.title}>
                        {tb.title}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );

  if (!mobileOpen) return null;

  return (
    <div className="absolute inset-0 z-40 flex">
      <button
        type="button"
        aria-label="Dismiss navigation backdrop"
        className="absolute inset-0 bg-neutral-950/50 backdrop-blur-[1px]"
        onClick={onCloseMobile}
      />
      <div className="relative z-10 h-full shadow-2xl">{content}</div>
    </div>
  );
};
