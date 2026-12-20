import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LearnerStore } from "../shared/types";
import { api } from "./api";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { NotebookWorkspace } from "./components/NotebookWorkspace";

const SPLIT_STORAGE_KEY = "matn_chat_split_ratio_v1";
const SELECTED_TB_STORAGE_KEY = "matn_selected_textbook_id_v1";

function loadSplitRatio(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num) && num >= 28 && num <= 72) return num;
  } catch {
    // ignore storage errors
  }
  return 46;
}

export default function App() {
  const [store, setStore] = useState<LearnerStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedTextbookId, setSelectedTextbookId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(SELECTED_TB_STORAGE_KEY);
    } catch {
      return null;
    }
  });

  const [splitPercent, setSplitPercent] = useState<number>(loadSplitRatio);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [mobilePane, setMobilePane] = useState<"chat" | "notebook">("chat");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingPersistTimersRef = useRef<Map<string, number>>(new Map());

  // Keep unified dark matte appearance for both halves.
  useEffect(() => {
    document.documentElement.classList.add("dark");
  }, []);

  // Load shared learner store (contains textbooks, active selections, chats, state, questions).
  useEffect(() => {
    let cancelled = false;
    api
      .getStore()
      .then((res) => {
        if (cancelled) return;
        setStore(res.store);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load workspace.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync font scale for chat prose from shared settings.
  useEffect(() => {
    if (!store) return;
    document.documentElement.style.setProperty(
      "--app-font-scale",
      String((store.settings.font_scale || 100) / 100)
    );
  }, [store?.settings.font_scale]);

  // Persist selected textbook tab id & split ratio.
  useEffect(() => {
    if (selectedTextbookId) {
      try {
        window.localStorage.setItem(SELECTED_TB_STORAGE_KEY, selectedTextbookId);
      } catch {
        // ignore
      }
    }
  }, [selectedTextbookId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(splitPercent));
    } catch {
      // ignore
    }
  }, [splitPercent]);

  // Non-archived textbooks are shared 1:1 between Chat and Notebook.
  const sharedTextbooks = useMemo(
    () => (store ? store.textbooks.filter((t) => !t.archived) : []),
    [store]
  );

  const activeTextbookIds = useMemo(() => {
    if (!store) return [];
    const validSet = new Set(sharedTextbooks.map((t) => t.id));
    const raw = Array.isArray(store.active_textbook_ids)
      ? store.active_textbook_ids
      : store.active_textbook_id
        ? [store.active_textbook_id]
        : [];
    const firstValid = raw.find((id) => validSet.has(id));
    return firstValid ? [firstValid] : [];
  }, [store, sharedTextbooks]);

  const syncedInitRef = useRef(false);

  // Keep selectedTextbookId and the single active textbook 1:1 synchronized.
  useEffect(() => {
    if (!store) return;
    if (sharedTextbooks.length === 0) {
      if (selectedTextbookId !== null) setSelectedTextbookId(null);
      return;
    }

    const rawActive = Array.isArray(store.active_textbook_ids)
      ? store.active_textbook_ids
      : store.active_textbook_id
        ? [store.active_textbook_id]
        : [];
    const activeId = activeTextbookIds[0] ?? null;
    const selectedIsValid = sharedTextbooks.some((t) => t.id === selectedTextbookId);

    // On initial load, honor an open right-side tab if valid so user sees the tab they had open as active.
    if (!syncedInitRef.current) {
      syncedInitRef.current = true;
      const targetId = selectedIsValid
        ? (selectedTextbookId as string)
        : activeId ?? sharedTextbooks[0].id;
      if (selectedTextbookId !== targetId) {
        setSelectedTextbookId(targetId);
      }
      if (rawActive.length !== 1 || rawActive[0] !== targetId) {
        setStore((curr) =>
          curr
            ? {
                ...curr,
                active_textbook_ids: [targetId],
                active_textbook_id: targetId,
                chat_threads: (curr.chat_threads ?? []).map((t) =>
                  t.id === curr.active_thread_id
                    ? { ...t, textbook_ids: [targetId], textbook_id: targetId }
                    : t
                ),
              }
            : curr
        );
        api.setActiveTextbooks([targetId]).then((res) => setStore(res.store)).catch(() => {});
      }
      return;
    }

    if (!selectedIsValid) {
      const nextId = activeId ?? sharedTextbooks[0].id;
      setSelectedTextbookId(nextId);
      if (rawActive.length !== 1 || rawActive[0] !== nextId) {
        api.setActiveTextbooks([nextId]).then((res) => setStore(res.store)).catch(() => {});
      }
      return;
    }

    // If store's active textbook drifted away (e.g. after switching/deleting tabs), reconcile right tab.
    if (activeId && activeId !== selectedTextbookId) {
      setSelectedTextbookId(activeId);
    } else if (!activeId && selectedTextbookId) {
      api.setActiveTextbooks([selectedTextbookId]).then((res) => setStore(res.store)).catch(() => {});
    }
  }, [store, sharedTextbooks, selectedTextbookId, activeTextbookIds]);

  // Drag handler for split-screen divider.
  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(72, Math.max(28, rawPct)));
    };
    const onUp = () => setIsDraggingSplit(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [isDraggingSplit]);

  // Clear pending timers on unmount.
  useEffect(() => {
    const timers = pendingPersistTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  // Immediate shared state update + server persistence when Notebook edits a textbook.
  const handleUpdateTextbookContent = useCallback(
    (id: string, nextContent: string, persist = true) => {
      const nowIso = new Date().toISOString();
      setStore((curr) => {
        if (!curr) return curr;
        return {
          ...curr,
          textbooks: curr.textbooks.map((tb) =>
            tb.id === id ? { ...tb, content: nextContent, updated_at: nowIso } : tb
          ),
        };
      });

      if (!persist) return;

      const existingTimer = pendingPersistTimersRef.current.get(id);
      if (existingTimer) window.clearTimeout(existingTimer);
      pendingPersistTimersRef.current.delete(id);

      api
        .updateTextbook(id, { content: nextContent })
        .catch(() => {
          // Keep local edit visible; next explicit save/reload reconciles cleanly.
        });
    },
    []
  );

  const handleRenameTextbook = useCallback((id: string, nextTitle: string) => {
    const cleaned = nextTitle.trim();
    if (!cleaned) return;
    const nowIso = new Date().toISOString();
    setStore((curr) => {
      if (!curr) return curr;
      return {
        ...curr,
        textbooks: curr.textbooks.map((tb) =>
          tb.id === id ? { ...tb, title: cleaned, updated_at: nowIso } : tb
        ),
      };
    });
    api.updateTextbook(id, { title: cleaned }).catch(() => {});
  }, []);

  const handleCreateTextbook = useCallback(
    async (input: { title: string; content: string; activate?: boolean }) => {
      try {
        const res = await api.createTextbook({
          title: input.title,
          content: input.content,
          activate: true,
        });
        setStore(res.store);
        setSelectedTextbookId(res.textbook.id);
      } catch {
        // Ignore gracefully
      }
    },
    []
  );

  const handleDeleteTextbook = useCallback(async (id: string) => {
    try {
      const res = await api.deleteTextbook(id);
      setStore(res.store);
      setSelectedTextbookId(res.store.active_textbook_id ?? null);
    } catch {
      // Ignore gracefully
    }
  }, []);

  const handleSelectActiveTextbook = useCallback(
    async (id: string) => {
      setSelectedTextbookId(id);
      if (!store) return;
      const currentSingle =
        Array.isArray(store.active_textbook_ids) && store.active_textbook_ids.length === 1
          ? store.active_textbook_ids[0]
          : null;
      if (currentSingle === id && store.active_textbook_id === id) return;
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
      try {
        const res = await api.setActiveTextbooks(nextIds);
        setStore(res.store);
      } catch {
        setStore(prevStore);
      }
    },
    [store]
  );

  const handleOpenTextbookInNotebook = useCallback(
    (id: string) => {
      setMobilePane("notebook");
      void handleSelectActiveTextbook(id);
    },
    [handleSelectActiveTextbook]
  );

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-[#141414] text-sm text-[#8a8a8a]">
        Loading workspace…
      </div>
    );
  }

  if (loadError || !store) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#141414] p-6 text-[#e8e8e8]">
        <p className="text-sm font-medium">{loadError ?? "Unable to load workspace."}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="cursor-pointer rounded-full bg-[#f2f2f2] px-4 py-1.5 text-xs font-medium text-[#141414]"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#121212]">
      {/* Mobile pane switcher (< lg) */}
      <div className="flex shrink-0 border-b border-[#262626] bg-[#121212] p-1 lg:hidden">
        <button
          type="button"
          onClick={() => setMobilePane("chat")}
          className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
            mobilePane === "chat"
              ? "bg-[#242424] text-[#f4f4f4]"
              : "text-[#8a8a8a] hover:text-[#d0d0d0]"
          }`}
        >
          Chat
        </button>
        <button
          type="button"
          onClick={() => setMobilePane("notebook")}
          className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
            mobilePane === "notebook"
              ? "bg-[#242424] text-[#f4f4f4]"
              : "text-[#8a8a8a] hover:text-[#d0d0d0]"
          }`}
        >
          Notebook
        </button>
      </div>

      {/* Desktop side-by-side split workspace (Chat LEFT | Divider | Notebook RIGHT) */}
      <div
        ref={containerRef}
        className={`relative flex min-h-0 flex-1 overflow-hidden ${
          isDraggingSplit ? "select-none cursor-col-resize" : ""
        }`}
      >
        {/* Left: Chat */}
        <section
          aria-label="Chat workspace"
          style={{ ["--split-w" as string]: `${splitPercent}%` }}
          className={`h-full min-w-0 shrink-0 overflow-hidden w-full lg:w-[var(--split-w)] ${
            mobilePane === "chat" ? "block" : "hidden lg:block"
          }`}
        >
          <ChatWorkspace
            store={store}
            setStore={setStore}
            onOpenTextbookInNotebook={handleOpenTextbookInNotebook}
          />
        </section>

        {/* Draggable split divider (desktop only) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat and notebook panels"
          aria-valuemin={28}
          aria-valuemax={72}
          aria-valuenow={Math.round(splitPercent)}
          tabIndex={0}
          onPointerDown={(e) => {
            e.preventDefault();
            setIsDraggingSplit(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              setSplitPercent((p) => Math.max(28, p - 3));
            } else if (e.key === "ArrowRight") {
              setSplitPercent((p) => Math.min(72, p + 3));
            }
          }}
          className="group relative hidden h-full w-[5px] shrink-0 cursor-col-resize items-center justify-center bg-[#1e1e1e] transition-colors hover:bg-[#3a3a3a] focus-visible:bg-[#4a4a4a] focus-visible:outline-none lg:flex"
        >
          <span
            aria-hidden="true"
            className="h-8 w-[1px] rounded-full bg-[#383838] transition-colors group-hover:bg-[#707070]"
          />
        </div>

        {/* Right: Dead-picture Textbook Notebook */}
        <section
          aria-label="Textbook notebook"
          className={`h-full min-w-0 flex-1 overflow-hidden lg:block ${
            mobilePane === "notebook" ? "block w-full" : "hidden lg:block"
          }`}
        >
          <NotebookWorkspace
            textbooks={sharedTextbooks}
            activeTextbookIds={activeTextbookIds}
            selectedTextbookId={selectedTextbookId}
            onSelectTextbook={(id) => {
              void handleSelectActiveTextbook(id);
            }}
            onUpdateContent={handleUpdateTextbookContent}
            onRenameTextbook={handleRenameTextbook}
            onCreateTextbook={handleCreateTextbook}
            onDeleteTextbook={handleDeleteTextbook}
            onToggleActivateTextbook={(id) => {
              void handleSelectActiveTextbook(id);
            }}
          />
        </section>
      </div>
    </div>
  );
}
