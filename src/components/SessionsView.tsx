import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { LearnerStore } from '../../shared/types';

interface SessionsViewProps {
  store: LearnerStore;
  interpreting: boolean;
  onInterpretNow: (clearChat: boolean) => Promise<void>;
  onAcceptProposal: (sessionId: number, proposalId: string) => Promise<void>;
  onOpenQuestions: () => void;
}

export const SessionsView: React.FC<SessionsViewProps> = ({
  store,
  interpreting,
  onInterpretNow,
  onAcceptProposal,
  onOpenQuestions,
}) => {
  const [clearAfter, setClearAfter] = useState(true);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const pendingCount = store.active_chat.length;

  const handleAccept = async (sessionId: number, proposalId: string) => {
    const key = `${sessionId}:${proposalId}`;
    setAcceptingId(key);
    try {
      await onAcceptProposal(sessionId, proposalId);
    } finally {
      setAcceptingId((prev) => (prev === key ? null : prev));
    }
  };

  return (
    <div className="space-y-6">
      {/* Pending Queue */}
      <div className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 tabular-nums">
            {pendingCount} active chat message{pendingCount === 1 ? '' : 's'} queued
          </p>
          <label className="inline-flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
            <input
              type="checkbox"
              checked={clearAfter}
              onChange={(e) => setClearAfter(e.target.checked)}
              className="rounded border-neutral-300 dark:border-neutral-600"
            />
            <span>Clear active chat window after interpreting</span>
          </label>
        </div>
        <button
          type="button"
          disabled={pendingCount === 0 || interpreting}
          onClick={() => onInterpretNow(clearAfter)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap"
        >
          {interpreting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{interpreting ? 'Interpreting...' : 'Interpret Now'}</span>
        </button>
      </div>

      {/* History */}
      <div className="space-y-4">
        <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          Session Audit Log ({store.sessions.length})
        </h2>

        {store.sessions.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">No completed sessions yet.</p>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border-t border-b border-neutral-200 dark:border-neutral-800">
            {store.sessions.map((s) => (
              <div key={s.session_id} className="py-5 space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 font-mono">
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    Session #{s.session_id}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{new Date(s.timestamp).toLocaleString()}</span>
                  <span aria-hidden="true">·</span>
                  <span>{s.textbook_title ?? 'Open Chat'}</span>
                </div>

                {Array.isArray(s.proposed_questions) && s.proposed_questions.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                      Proposed Questions ({s.proposed_questions.length})
                    </p>
                    <ul className="divide-y divide-neutral-100 dark:divide-neutral-800/80 border border-neutral-200 dark:border-neutral-800 rounded-lg bg-white dark:bg-[#171717]">
                      {s.proposed_questions.map((p) => {
                        const added = typeof p.added_question_id === 'number';
                        const key = `${s.session_id}:${p.id}`;
                        const busy = acceptingId === key;
                        const checkboxId = `proposal-${s.session_id}-${p.id}`;
                        return (
                          <li key={p.id} className="p-3 flex items-start gap-3">
                            <input
                              id={checkboxId}
                              type="checkbox"
                              checked={added}
                              disabled={added || busy}
                              onChange={() => {
                                if (!added && !busy) {
                                  void handleAccept(s.session_id, p.id);
                                }
                              }}
                              aria-label={`Add proposed question to Question List: ${p.prompt}`}
                              className="mt-0.5 h-4 w-4 rounded border-neutral-300 dark:border-neutral-600 text-black dark:text-white focus:ring-neutral-500 disabled:opacity-60 shrink-0 cursor-pointer disabled:cursor-default"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <label
                                htmlFor={checkboxId}
                                className={`block text-xs font-medium leading-relaxed rtl-auto ${
                                  added
                                    ? 'text-neutral-600 dark:text-neutral-400'
                                    : 'text-neutral-900 dark:text-neutral-100 cursor-pointer'
                                }`}
                              >
                                {p.prompt}
                              </label>
                              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed rtl-auto">
                                {p.answer}
                              </p>
                              {(p.hint || p.tags.length > 0 || added || busy) && (
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-[11px] text-neutral-400 dark:text-neutral-500">
                                  {p.hint && (
                                    <span className="rtl-auto">Hint: {p.hint}</span>
                                  )}
                                  {p.tags.length > 0 && (
                                    <span className="font-mono">
                                      {p.tags.map((t) => `#${t}`).join(' ')}
                                    </span>
                                  )}
                                  {busy && (
                                    <span className="inline-flex items-center gap-1 text-neutral-900 dark:text-neutral-100 font-medium">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      Adding...
                                    </span>
                                  )}
                                  {added && (
                                    <button
                                      type="button"
                                      onClick={onOpenQuestions}
                                      className="text-neutral-800 dark:text-neutral-200 font-medium hover:underline"
                                    >
                                      Added · Open Question List
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {s.added.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                      Added to My State ({s.added.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-700 dark:text-neutral-300">
                      {s.added.map((a) => (
                        <li key={a.id}>
                          <span className="font-mono text-neutral-400">#{a.id} [{a.scope}/{a.stance}]</span>{' '}
                          {a.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.changed.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                      Updated ({s.changed.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-700 dark:text-neutral-300">
                      {s.changed.map((c) => (
                        <li key={c.id}>
                          <span className="font-mono text-neutral-400">#{c.id} [{c.scope}/{c.stance}]</span>{' '}
                          {c.new_text}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.rejected.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
                      Rejected by Zero-Contamination Guard ({s.rejected.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-600 dark:text-neutral-400">
                      {s.rejected.map((r, i) => (
                        <li key={i}>
                          &ldquo;{r.text}&rdquo; — {r.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
