import { useState } from "react";
import { ChevronDown, ChevronUp, Undo2, X } from "lucide-react";

export interface DiagnosticEntry {
  attempt: number;
  mode: "stream" | "sync";
  phase: "start" | "chunk" | "stall" | "error" | "backoff" | "complete";
  elapsedMs: number;
  chars: number;
  message: string;
  timestamp: string;
}

export interface TidyToastState {
  id: number;
  kind: "success" | "error";
  message: string;
  fallbackUsed?: boolean;
  canUndo?: boolean;
  diagnostics?: DiagnosticEntry[];
}

interface TidyToastProps {
  toast: TidyToastState | null;
  onUndo: () => void;
  onDismiss: () => void;
}

export function TidyToast({ toast, onUndo, onDismiss }: TidyToastProps) {
  const [showLog, setShowLog] = useState(false);

  if (!toast) return null;

  const hasDiagnostics = Boolean(toast.diagnostics && toast.diagnostics.length > 0);

  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      className="absolute bottom-5 left-1/2 z-40 w-[min(92%,440px)] -translate-x-1/2 rounded-xl border border-[#323232] bg-[#1f1f1f] px-3.5 py-2.5 text-[12.5px] text-[#e8e8e8] shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
    >
      <div className="flex items-center justify-between gap-3">
        <span className={toast.kind === "error" ? "text-[#e5e5e5]" : "text-[#e8e8e8]"}>
          {toast.message}
        </span>

        <div className="flex shrink-0 items-center gap-1.5">
          {hasDiagnostics && (
            <button
              type="button"
              onClick={() => setShowLog((prev) => !prev)}
              className="flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-1 text-[11.5px] text-[#9a9a9a] hover:bg-[#2b2b2b] hover:text-[#e8e8e8]"
            >
              <span>Log</span>
              {showLog ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}

          {toast.canUndo && (
            <button
              type="button"
              onClick={() => {
                onUndo();
                onDismiss();
              }}
              className="flex cursor-pointer items-center gap-1 rounded-md bg-[#f2f2f2] px-2.5 py-1 text-[11.5px] font-medium text-[#141414] transition-colors hover:bg-white"
            >
              <Undo2 className="h-3 w-3" strokeWidth={2} />
              <span>Undo</span>
            </button>
          )}

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss notification"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[#7f7f7f] hover:bg-[#2b2b2b] hover:text-[#e8e8e8]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {showLog && hasDiagnostics && (
        <div className="matn-mono mt-2.5 max-h-36 overflow-y-auto rounded-lg border border-[#2c2c2c] bg-[#161616] p-2 text-[10.5px] leading-relaxed text-[#a8a8a8]">
          {toast.diagnostics?.map((entry, idx) => (
            <div key={`${entry.timestamp}-${idx}`} className="tabular-nums">
              <span className="text-[#6e6e6e]">+{entry.elapsedMs}ms</span>{" "}
              <span className="text-[#cfcfcf]">
                #{entry.attempt} {entry.mode}/{entry.phase}
              </span>{" "}
              — {entry.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
