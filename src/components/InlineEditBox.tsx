import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ClipboardPaste, Loader2, MapPin } from "lucide-react";
import type { TextDirection } from "../utils/direction";
import type { BlockType } from "../utils/markdown";
import type { EditMode, SpatialEditContext, TableEditMeta } from "../utils/edit";
import type { ContextMenuAction, ContextMenuTarget } from "./ContextMenu";
import { SttMicButton } from "./SttMicButton";
import { useLiveTranscription } from "../hooks/useLiveTranscription";
import { mergeTranscript } from "../utils/stt";

export interface InlineEditRequest {
  x: number;
  y: number;
  preview: string;
  label: string;
  mode: EditMode;
  targetType: BlockType | "insert";
  source: "rendered" | "raw";
  blockIndex?: number;
  insertAtIndex?: number;
  selectedText: string;
  beforeContext: string;
  afterContext: string;
  tableMeta?: TableEditMeta;
  contextTarget: ContextMenuTarget;
  context?: SpatialEditContext;
  pointerWord?: string;
  rawStart?: number;
  rawEnd?: number;
}

interface InlineEditBoxProps {
  request: InlineEditRequest;
  dir: TextDirection;
  isSubmitting: boolean;
  errorMessage: string | null;
  onSubmit: (instruction: string) => void;
  onPasteText: (rawText: string) => void;
  onQuickDelete: () => void;
  onManualAction: (action: ContextMenuAction) => void;
  onClose: () => void;
}

export function InlineEditBox({
  request,
  isSubmitting,
  errorMessage,
  onSubmit,
  onPasteText,
  onClose,
}: InlineEditBoxProps) {
  const [mode, setMode] = useState<"ai" | "paste">("ai");
  const [instruction, setInstruction] = useState("");
  const [pastedDraft, setPastedDraft] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pasteAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const sttBaseRef = useRef("");
  const instructionRef = useRef(instruction);
  instructionRef.current = instruction;
  const pastedDraftRef = useRef(pastedDraft);
  pastedDraftRef.current = pastedDraft;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [pos, setPos] = useState({ left: request.x, top: request.y });

  const stt = useLiveTranscription({
    onSessionStart: () => {
      sttBaseRef.current = modeRef.current === "paste" ? pastedDraftRef.current : instructionRef.current;
    },
    onTranscriptUpdate: (committed, interim) => {
      if (modeRef.current === "paste") {
        setPastedDraft(mergeTranscript(sttBaseRef.current, committed, interim, " "));
      } else {
        setInstruction(mergeTranscript(sttBaseRef.current, committed, interim, " "));
      }
    },
  });

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const gap = 16;
    const left = Math.min(Math.max(pad, request.x - 24), window.innerWidth - rect.width - pad);
    const fitsBelow = request.y + gap + rect.height <= window.innerHeight - pad;
    const preferredTop = fitsBelow
      ? request.y + gap
      : request.y - rect.height - gap;
    const top = Math.min(Math.max(pad, preferredTop), window.innerHeight - rect.height - pad);
    setPos({ left, top });
  }, [request.x, request.y, errorMessage, mode]);

  useEffect(() => {
    if (mode === "paste") {
      pasteAreaRef.current?.focus();
    } else {
      inputRef.current?.focus();
    }
  }, [request.x, request.y, request.blockIndex, request.mode, mode]);

  useEffect(() => {
    setMode("ai");
    setInstruction("");
    setPastedDraft("");
    if (stt.isActive) {
      stt.stop();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.x, request.y, request.blockIndex, request.mode, request.selectedText]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (isSubmitting) return;
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        if (stt.isActive) stt.stop();
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isSubmitting) {
        e.preventDefault();
        if (stt.isActive) stt.stop();
        onClose();
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isSubmitting, onClose, stt]);

  const handleOpenPasteMode = async () => {
    if (stt.isActive) stt.stop();
    setMode("paste");
    // Best-effort clipboard prefill; if blocked (e.g. iframe policy), the focused textarea lets users Ctrl+V directly.
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        const clip = await navigator.clipboard.readText();
        if (clip && !pastedDraftRef.current) {
          setPastedDraft(clip);
        }
      }
    } catch {
      // Ignore clipboard permission errors cleanly and leave textarea focused.
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (stt.isActive) stt.stop();
    if (isSubmitting) return;
    if (mode === "paste") {
      if (!pastedDraft.trim()) return;
      onPasteText(pastedDraft);
      return;
    }
    const trimmed = instruction.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  const pointerWord = request.pointerWord?.trim() ?? "";
  const canSubmit = mode === "paste" ? Boolean(pastedDraft.trim()) : Boolean(instruction.trim());

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label="Edit note from this point"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-[min(92vw,420px)] rounded-xl border border-[#3a3a3a] bg-[#202020] p-3 text-[12.5px] text-[#e8e8e8] shadow-[0_20px_50px_rgba(0,0,0,0.72)]"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-2">
        {mode === "ai" ? (
          <div className="flex items-center gap-1.5 rounded-lg border border-[#353535] bg-[#151515] pr-1.5 transition-colors focus-within:border-[#5c5c5c]">
            <input
              ref={inputRef}
              type="text"
              value={instruction}
              disabled={isSubmitting}
              dir="auto"
              onChange={(e) => {
                if (stt.isActive) sttBaseRef.current = e.target.value;
                setInstruction(e.target.value);
              }}
              placeholder="What should change?"
              aria-label="What should change"
              className="min-w-0 flex-1 bg-transparent pl-3 pr-1 py-2.5 text-[13px] text-[#f2f2f2] placeholder-[#686868] outline-none disabled:opacity-60"
            />
            <SttMicButton
              status={stt.status}
              onClick={stt.toggle}
              disabled={isSubmitting}
              label="inline edit dictation"
            />
          </div>
        ) : (
          <div className="relative rounded-lg border border-[#353535] bg-[#151515] transition-colors focus-within:border-[#5c5c5c]">
            <textarea
              ref={pasteAreaRef}
              rows={5}
              value={pastedDraft}
              disabled={isSubmitting}
              dir="auto"
              onChange={(e) => {
                if (stt.isActive) sttBaseRef.current = e.target.value;
                setPastedDraft(e.target.value);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (pastedDraft.trim() && !isSubmitting) {
                    if (stt.isActive) stt.stop();
                    onPasteText(pastedDraft);
                  }
                }
              }}
              placeholder="Paste text here (Ctrl+V) or dictate..."
              aria-label="Paste text to insert"
              className="block w-full resize-y bg-transparent pl-3 pr-10 py-2.5 text-[13px] leading-relaxed text-[#f2f2f2] placeholder-[#686868] outline-none disabled:opacity-60"
            />
            <div className="absolute right-1.5 bottom-1.5">
              <SttMicButton
                status={stt.status}
                onClick={stt.toggle}
                disabled={isSubmitting}
                label="paste box dictation"
              />
            </div>
          </div>
        )}

        {(errorMessage || stt.error) && (
          <p role="alert" className="px-0.5 text-[11.5px] leading-snug text-[#e5e5e5]">
            {errorMessage || stt.error}
          </p>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex min-w-0 items-center gap-2">
            {mode === "ai" ? (
              <button
                type="button"
                onClick={() => void handleOpenPasteMode()}
                disabled={isSubmitting}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[#363636] bg-[#282828] px-2.5 py-1 text-[11.5px] font-medium text-[#d4d4d4] transition-colors hover:border-[#4d4d4d] hover:bg-[#313131] hover:text-white disabled:opacity-40"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>Paste text</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (stt.isActive) stt.stop();
                  setMode("ai");
                }}
                disabled={isSubmitting}
                className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[11.5px] text-[#9a9a9a] transition-colors hover:bg-[#2b2b2b] hover:text-[#e8e8e8] disabled:opacity-40"
              >
                Back to edit
              </button>
            )}

            {mode === "ai" && pointerWord && (
              <div className="flex min-w-0 items-center gap-1 text-[11px] text-[#7a7a7a]">
                <MapPin className="h-3 w-3 shrink-0 text-[#6e6e6e]" />
                <span dir="auto" className="truncate">
                  {pointerWord}
                </span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (stt.isActive) stt.stop();
                onClose();
              }}
              disabled={isSubmitting}
              className="cursor-pointer rounded-md px-2.5 py-1 text-[12px] text-[#9a9a9a] transition-colors hover:bg-[#2b2b2b] hover:text-[#e8e8e8] disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit || isSubmitting}
              className="flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f5f5f5] px-3.5 py-1 text-[12px] font-medium text-[#141414] transition-colors hover:bg-white disabled:cursor-default disabled:opacity-40"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Updating…</span>
                </>
              ) : (
                <span>{mode === "paste" ? "Insert" : "Apply"}</span>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
