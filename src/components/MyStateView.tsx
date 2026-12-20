import React, { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { LearnerStore, StateItem, StateScope } from '../../shared/types';
import { SCOPE_META, STATE_SCOPES } from '../../shared/tagging';
import { SessionsView } from './SessionsView';

interface MyStateViewProps {
  store: LearnerStore;
  interpreting: boolean;
  onInterpretNow: (clearChat: boolean) => Promise<void>;
  onAcceptProposal: (sessionId: number, proposalId: string) => Promise<void>;
  onOpenQuestions: () => void;
  onCreateState: (input: {
    text: string;
    tags: string[];
  }) => Promise<void>;
  onUpdateState: (
    id: number,
    patch: {
      text: string;
      tags: string[];
    },
  ) => Promise<void>;
  onDeleteState: (id: number) => Promise<void>;
}

export const MyStateView: React.FC<MyStateViewProps> = ({
  store,
  interpreting,
  onInterpretNow,
  onAcceptProposal,
  onOpenQuestions,
  onCreateState,
  onUpdateState,
  onDeleteState,
}) => {
  const [activeTab, setActiveTab] = useState<'notes' | 'sessions'>('notes');
  const [search, setSearch] = useState('');
  const [selectedScope, setSelectedScope] = useState<StateScope | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');

  // Simple create / edit form
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const scopeCounts = useMemo(() => {
    const counts = new Map<StateScope, number>();
    for (const item of store.state_items) {
      counts.set(item.scope, (counts.get(item.scope) ?? 0) + 1);
    }
    return counts;
  }, [store.state_items]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of store.state_items) {
      if (selectedScope !== 'all' && item.scope !== selectedScope) continue;
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [store.state_items, selectedScope]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return store.state_items.filter((item) => {
      if (selectedScope !== 'all' && item.scope !== selectedScope) return false;
      if (selectedTag !== 'all' && !item.tags.includes(selectedTag)) return false;
      if (q) {
        const hay = `${item.text} ${item.scope} ${item.tags.join(' ')} ${item.subject_paths.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [store.state_items, search, selectedScope, selectedTag]);

  const startNew = () => {
    setEditingId(null);
    setText('');
    setTagsRaw('');
    setFormError(null);
    setShowForm(true);
  };

  const startEdit = (item: StateItem) => {
    setEditingId(item.id);
    setText(item.text);
    setTagsRaw(item.tags.join(', '));
    setFormError(null);
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!text.trim()) return;
    const tags = tagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    setSubmitting(true);
    try {
      if (editingId !== null) {
        await onUpdateState(editingId, {
          text: text.trim(),
          tags,
        });
      } else {
        await onCreateState({
          text: text.trim(),
          tags,
        });
      }
      setShowForm(false);
      setEditingId(null);
      setText('');
      setTagsRaw('');
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to save note.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-5 md:px-10 pt-16 pb-8 lg:py-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Clean Header */}
        <div className="space-y-4 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                My State
              </h1>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Your permanent notes, preferences, strengths, and gaps. Decision 2 reads each note directly to judge relevance; tags are only for finding notes manually.
              </p>
            </div>
            {activeTab === 'notes' && (
              <button
                type="button"
                onClick={startNew}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Note</span>
              </button>
            )}
          </div>

          <div role="tablist" aria-label="My State sections" className="flex items-center gap-6 text-xs font-medium">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              onClick={() => setActiveTab('notes')}
              className={`pb-2.5 border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'notes'
                  ? 'border-black text-black dark:border-white dark:text-white'
                  : 'border-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              Notes ({store.state_items.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'sessions'}
              onClick={() => setActiveTab('sessions')}
              className={`pb-2.5 border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'sessions'
                  ? 'border-black text-black dark:border-white dark:text-white'
                  : 'border-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              Sessions ({store.sessions.length})
            </button>
          </div>
        </div>

        {activeTab === 'sessions' ? (
          <SessionsView
            store={store}
            interpreting={interpreting}
            onInterpretNow={onInterpretNow}
            onAcceptProposal={onAcceptProposal}
            onOpenQuestions={onOpenQuestions}
          />
        ) : (
        <>
        {/* Minimal Create / Edit Form */}
        {showForm && (
          <form
            onSubmit={handleSubmit}
            className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] space-y-4"
          >
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              {editingId !== null ? 'Edit Note' : 'New Note'}
            </h2>
            <div>
              <label htmlFor="state-text" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Note
              </label>
              <textarea
                id="state-text"
                required
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Write a personal preference, strength, gap, or thought..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 rtl-auto"
              />
            </div>
            <div>
              <label htmlFor="state-tags" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Tags (optional, comma-separated — for manual lookup)
              </label>
              <input
                id="state-tags"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                placeholder="e.g. pmic, charging, preference"
                className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 rtl-auto"
              />
            </div>

            {formError && (
              <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
                {formError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingId(null);
                  setFormError(null);
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50"
              >
                {submitting ? 'Saving...' : editingId !== null ? 'Save Changes' : 'Save Note'}
              </button>
            </div>
          </form>
        )}

        {/* Simple Search & Scope / Manual Tag Filters */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
            <input
              type="search"
              aria-label="Search notes"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes or tags..."
              className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100"
            />
          </div>
          <select
            aria-label="Filter by scope"
            value={selectedScope}
            onChange={(e) => {
              const nextScope = e.target.value as StateScope | 'all';
              setSelectedScope(nextScope);
              setSelectedTag('all');
            }}
            className="px-3 py-2 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-800 dark:text-neutral-200 sm:w-40"
          >
            <option value="all">All scopes ({store.state_items.length})</option>
            {STATE_SCOPES.filter((sc) => (scopeCounts.get(sc) ?? 0) > 0).map((sc) => (
              <option key={sc} value={sc}>
                {SCOPE_META[sc].label} ({scopeCounts.get(sc) ?? 0})
              </option>
            ))}
          </select>
          {allTags.length > 0 && (
            <select
              aria-label="Filter by tag"
              value={selectedTag}
              onChange={(e) => setSelectedTag(e.target.value)}
              className="px-3 py-2 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-800 dark:text-neutral-200 sm:w-48"
            >
              <option value="all">All tags ({allTags.length})</option>
              {allTags.map(([tag, count]) => (
                <option key={tag} value={tag}>
                  {tag} ({count})
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Clean Notes List */}
        {filteredItems.length === 0 ? (
          <div className="py-12 text-center space-y-2 border border-dashed border-neutral-300 dark:border-neutral-700 rounded-xl">
            <p className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
              {store.state_items.length === 0 ? 'No notes yet' : 'No matching notes'}
            </p>
            {(selectedScope !== 'all' || selectedTag !== 'all' || search.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedScope('all');
                  setSelectedTag('all');
                  setSearch('');
                }}
                className="text-xs font-medium text-black dark:text-white hover:underline"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border-t border-b border-neutral-200 dark:border-neutral-800">
            {filteredItems.map((item) => (
              <div key={item.id} className="py-4 flex items-start justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <p className="text-sm text-neutral-900 dark:text-neutral-100 leading-relaxed rtl-auto">
                    {item.text}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedScope((prev) => (prev === item.scope ? 'all' : item.scope))
                      }
                      className={`font-medium hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline ${
                        selectedScope === item.scope ? 'text-black dark:text-white' : ''
                      }`}
                    >
                      {SCOPE_META[item.scope].label}
                    </button>
                    {item.tags.map((tag) => (
                      <React.Fragment key={tag}>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => setSelectedTag((prev) => (prev === tag ? 'all' : tag))}
                          className={`hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline ${
                            selectedTag === tag ? 'font-medium text-black dark:text-white' : ''
                          }`}
                        >
                          #{tag}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEdit(item)}
                    aria-label={`Edit note ${item.id}`}
                    className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteState(item.id)}
                    aria-label={`Delete note ${item.id}`}
                    className="p-1.5 rounded-md text-neutral-500 hover:text-black dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
};
