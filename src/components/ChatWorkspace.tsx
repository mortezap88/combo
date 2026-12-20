import React, { useState } from "react";
import { Menu, X } from "lucide-react";
import type {
  AppSettings,
  ChatMessage,
  LearnerStore,
  QuestionStage,
  Textbook,
} from "../../shared/types";
import { api } from "../api";
import { Sidebar, type NavSection } from "./Sidebar";
import { ChatView } from "./ChatView";
import { TextbooksView } from "./TextbooksView";
import { MyStateView } from "./MyStateView";
import { QuestionsView } from "./QuestionsView";
import { SettingsView } from "./SettingsView";

interface ChatWorkspaceProps {
  store: LearnerStore;
  setStore: React.Dispatch<React.SetStateAction<LearnerStore | null>>;
  onOpenTextbookInNotebook: (id: string) => void;
}

const SECTION_LABELS: Record<NavSection, string> = {
  chat: "Active textbook:",
  textbooks: "Textbooks",
  state: "My State",
  questions: "Question List",
  settings: "Settings",
};

export function ChatWorkspace({
  store,
  setStore,
  onOpenTextbookInNotebook,
}: ChatWorkspaceProps) {
  const [activeSection, setActiveSection] = useState<NavSection>("chat");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [interpreting, setInterpreting] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [draftQuestion, setDraftQuestion] = useState<{
    prompt: string;
    answer: string;
    subject_paths: string[];
    tags: string[];
  } | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4500);
  };

  const runAction = async <T,>(fn: () => Promise<T>, onOk?: (res: T) => void) => {
    setErrorBanner(null);
    try {
      const res = await fn();
      onOk?.(res);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    }
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    await runAction(
      () => api.updateSettings(patch),
      (res) => setStore(res.store)
    );
  };

  const handleSendMessage = async (
    text: string,
    images?: Array<{ mime_type: string; data: string }>
  ) => {
    const prevStore = store;
    const tempUserId = `temp_u_${Date.now()}`;
    const tempAssistantId = `temp_a_${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      id: tempUserId,
      role: "user",
      text,
      ...(images && images.length > 0 ? { images } : {}),
      timestamp: new Date().toISOString(),
      textbook_id: store.active_textbook_id,
    };

    setStore({
      ...store,
      active_chat: [...store.active_chat, optimisticMsg],
    });
    setSending(true);
    setErrorBanner(null);

    let streamedText = "";
    try {
      await api.sendChatStream(text, images, {
        onStart: (serverStore) => {
          setStore(serverStore);
        },
        onDelta: (chunk) => {
          streamedText += chunk;
          setSending(false);
          setStore((curr) => {
            if (!curr) return curr;
            const existingIdx = curr.active_chat.findIndex((m) => m.id === tempAssistantId);
            if (existingIdx >= 0) {
              const updated = [...curr.active_chat];
              updated[existingIdx] = { ...updated[existingIdx], text: streamedText };
              return { ...curr, active_chat: updated };
            }
            return {
              ...curr,
              active_chat: [
                ...curr.active_chat,
                {
                  id: tempAssistantId,
                  role: "assistant",
                  text: streamedText,
                  timestamp: new Date().toISOString(),
                  textbook_id: curr.active_textbook_id,
                },
              ],
            };
          });
        },
        onDone: (finalStore) => {
          setStore(finalStore);
        },
      });
    } catch (err: unknown) {
      setStore(prevStore);
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      setSending(false);
    }
  };

  const handleCreateChat = async () => {
    await runAction(
      () => api.createChatThread(),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
      }
    );
  };

  const handleSelectChat = async (id: string) => {
    await runAction(
      () => api.selectChatThread(id),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
      }
    );
  };

  const handleDeleteChat = async (id: string) => {
    await runAction(
      () => api.deleteChatThread(id),
      (res) => {
        setStore(res.store);
        showNotice("Chat deleted.");
      }
    );
  };

  const handleInterpret = async (clearChat: boolean) => {
    setInterpreting(true);
    try {
      await runAction(
        () => api.interpretSession(clearChat),
        (res) => {
          setStore(res.store);
          const s = res.session;
          const propCount = s.proposed_questions?.length ?? 0;
          const propNote =
            propCount > 0 ? `, ${propCount} question proposal${propCount === 1 ? "" : "s"}` : "";
          showNotice(
            `Session #${s.session_id} complete: ${s.added.length} added, ${s.changed.length} updated, ${s.rejected.length} rejected${propNote}.`
          );
        }
      );
    } finally {
      setInterpreting(false);
    }
  };

  const handleAcceptProposal = async (sessionId: number, proposalId: string) => {
    await runAction(
      () => api.acceptProposedQuestion(sessionId, proposalId),
      (res) => {
        setStore(res.store);
        if (res.question) {
          showNotice(`Added Q#${res.question.id} to Question List.`);
        }
      }
    );
  };

  const handleAcceptChatProposal = async (messageId: string, proposalId: string) => {
    await runAction(
      () => api.acceptChatProposedQuestion(messageId, proposalId),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleToggleTextbook = async (id: string) => {
    const prevStore = store;
    const nextIds = [id];
    const nextThreads = (store.chat_threads ?? []).map((t) =>
      t.id === store.active_thread_id
        ? { ...t, textbook_ids: nextIds, textbook_id: id }
        : t
    );
    setStore({
      ...store,
      active_textbook_ids: nextIds,
      active_textbook_id: id,
      chat_threads: nextThreads,
    });
    onOpenTextbookInNotebook(id);
    setErrorBanner(null);
    try {
      const res = await api.setActiveTextbooks(nextIds);
      setStore(res.store);
    } catch (err: unknown) {
      setStore(prevStore);
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    }
  };

  const handleExtractQuestions = async (textbookId: string) => {
    setExtracting(true);
    try {
      await runAction(
        () => api.extractQuestions({ source: "textbook", textbook_id: textbookId, count: 4 }),
        (res) => {
          setStore(res.store);
          showNotice(`Extracted ${res.created.length} questions into Question List.`);
        }
      );
    } finally {
      setExtracting(false);
    }
  };

  const handleMoveQuestionStage = async (id: number, stage: QuestionStage) => {
    await runAction(
      () => api.moveQuestionStage(id, stage),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleChatQuestionReview = async (
    id: number,
    messages: Array<{ role: "user" | "assistant"; text: string }>
  ): Promise<{ replyText: string }> => {
    return api.chatQuestionReview(id, messages);
  };

  const activeTextbookIds = Array.isArray(store.active_textbook_ids)
    ? store.active_textbook_ids
    : store.active_textbook_id
      ? [store.active_textbook_id]
      : [];
  const activeBook = store.textbooks.find(
    (t) => !t.archived && activeTextbookIds.includes(t.id)
  );

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#141414] text-neutral-100">
      {/* Slim 38px top bar aligned with right Notebook TabBar */}
      <header className="flex h-[38px] shrink-0 items-center justify-between border-b border-[#252525] bg-[#121212] px-2.5 select-none">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open chat menu"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#b8b8b8] transition-colors hover:bg-[#222222] hover:text-white"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="shrink-0 text-[12px] font-medium tracking-[0.01em] text-[#e6e6e6]">
            {SECTION_LABELS[activeSection]}
          </span>
          {activeSection === "chat" && activeBook && (
            <span className="min-w-0 truncate text-[12px] text-neutral-300">
              {activeBook.title}
            </span>
          )}
        </div>
      </header>

      {errorBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-700 bg-neutral-900 px-4 py-2 text-xs text-neutral-200"
        >
          <span className="break-words">{errorBanner}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 p-0.5 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 bg-neutral-800 px-4 py-1.5 text-xs text-neutral-100 border-b border-neutral-700"
        >
          <span className="break-words">{notice}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setNotice(null)}
            className="shrink-0 p-0.5 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <main className="relative min-h-0 flex-1 overflow-hidden">
        {activeSection === "chat" && (
          <ChatView
            store={store}
            sending={sending}
            extractingQuestions={extracting}
            hideSourceToggle
            onSendMessage={handleSendMessage}
            onExtractQuestionsFromTextbook={handleExtractQuestions}
            onAcceptProposedQuestion={handleAcceptChatProposal}
            onOpenTextbooks={() => setActiveSection("textbooks")}
          />
        )}
        {activeSection === "textbooks" && (
          <TextbooksView
            store={store}
            extracting={extracting}
            onCreate={async (input) => {
              await runAction(
                () => api.createTextbook(input),
                (res) => {
                  setStore(res.store);
                  onOpenTextbookInNotebook(res.textbook.id);
                  showNotice(`Textbook "${res.textbook.title}" added.`);
                }
              );
            }}
            onUpdate={async (id, patch: Partial<Textbook>) => {
              await runAction(
                () => api.updateTextbook(id, patch),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook updated.");
                }
              );
            }}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteTextbook(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook deleted.");
                }
              );
            }}
            onExtractQuestions={handleExtractQuestions}
          />
        )}
        {activeSection === "state" && (
          <MyStateView
            store={store}
            interpreting={interpreting}
            onInterpretNow={handleInterpret}
            onAcceptProposal={handleAcceptProposal}
            onOpenQuestions={() => setActiveSection("questions")}
            onCreateState={async ({ text, tags }) => {
              const res = await api.createState({
                text,
                tags,
                scope: "cognitive",
                stance: "fact",
                source_type: "manual",
                subject_paths: [],
              });
              setStore(res.store);
              showNotice("Note saved to My State.");
            }}
            onUpdateState={async (id, { text, tags }) => {
              const res = await api.updateState(id, { text, tags });
              setStore(res.store);
              showNotice("Note updated.");
            }}
            onDeleteState={async (id) => {
              await runAction(
                () => api.deleteState(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Note deleted.");
                }
              );
            }}
          />
        )}
        {activeSection === "questions" && (
          <QuestionsView
            store={store}
            onMoveStage={handleMoveQuestionStage}
            onChatReview={handleChatQuestionReview}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteQuestion(id),
                (res) => {
                  setStore(res.store);
                }
              );
            }}
          />
        )}
        {activeSection === "settings" && (
          <SettingsView
            store={store}
            onUpdateSettings={handleUpdateSettings}
            onImportStore={async (incoming) => {
              await runAction(
                () => api.importStore(incoming),
                (res) => setStore(res.store)
              );
            }}
            onNotify={showNotice}
          />
        )}
      </main>

      <Sidebar
        store={store}
        activeSection={activeSection}
        mobileOpen={drawerOpen}
        interpreting={interpreting}
        onSelectSection={setActiveSection}
        onToggleTextbook={handleToggleTextbook}
        onCreateChat={handleCreateChat}
        onSelectChat={handleSelectChat}
        onDeleteChat={handleDeleteChat}
        onInterpretSession={() => handleInterpret(false)}
        onCloseMobile={() => setDrawerOpen(false)}
      />

      {draftQuestion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save answer to Question List"
          className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/50 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!draftQuestion.prompt.trim() || !draftQuestion.answer.trim()) return;
              await runAction(
                () =>
                  api.createQuestion({
                    prompt: draftQuestion.prompt,
                    answer: draftQuestion.answer,
                    source: "chat_extracted",
                    subject_paths: draftQuestion.subject_paths,
                    tags: draftQuestion.tags,
                  }),
                (res) => {
                  setStore(res.store);
                  setDraftQuestion(null);
                  showNotice(`Saved Q#${res.question.id} to Question List.`);
                }
              );
            }}
            className="w-full max-w-lg space-y-4 rounded-xl border border-neutral-800 bg-[#171717] p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-100">
                Save to Question List (SM-2)
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setDraftQuestion(null)}
                className="p-1 text-neutral-400 hover:text-neutral-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="modal-q-prompt"
                className="mb-1 block text-xs font-medium text-neutral-400"
              >
                Question Prompt
              </label>
              <textarea
                id="modal-q-prompt"
                required
                rows={2}
                value={draftQuestion.prompt}
                onChange={(e) => setDraftQuestion({ ...draftQuestion, prompt: e.target.value })}
                className="rtl-auto w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="modal-q-answer"
                className="mb-1 block text-xs font-medium text-neutral-400"
              >
                Answer
              </label>
              <textarea
                id="modal-q-answer"
                required
                rows={4}
                value={draftQuestion.answer}
                onChange={(e) => setDraftQuestion({ ...draftQuestion, answer: e.target.value })}
                className="rtl-auto w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftQuestion(null)}
                className="rounded-lg px-3.5 py-2 text-xs font-medium text-neutral-400 hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-white px-4 py-2 text-xs font-medium text-black hover:bg-neutral-200"
              >
                Save Card
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
