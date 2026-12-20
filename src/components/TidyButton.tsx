import { Loader2, Sparkles, Square } from "lucide-react";

interface TidyButtonProps {
  isTidying: boolean;
  disabled: boolean;
  onTidy: () => void;
  onStop: () => void;
  inline?: boolean;
}

export function TidyButton({ isTidying, disabled, onTidy, onStop, inline = false }: TidyButtonProps) {
  return (
    <button
      type="button"
      onClick={isTidying ? onStop : onTidy}
      disabled={!isTidying && disabled}
      aria-label={isTidying ? "Stop tidying" : "Tidy note"}
      title={isTidying ? "Stop tidying" : "Rewrite and organize this note"}
      className={`${inline ? "relative" : "absolute top-[50px] right-4 z-30 sm:right-5"} flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap shadow-[0_6px_22px_rgba(0,0,0,0.4)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 ${
        isTidying
          ? "bg-[#2b2b2b] text-[#f0f0f0] ring-1 ring-[#444444] hover:bg-[#353535]"
          : "bg-[#f5f5f5] text-[#141414] hover:bg-white active:scale-[0.98] disabled:cursor-default disabled:opacity-40"
      }`}
    >
      {isTidying ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#c8c8c8]" strokeWidth={2} />
          <span>Stop</span>
          <Square className="ml-0.5 h-2.5 w-2.5 fill-current text-[#a0a0a0]" />
        </>
      ) : (
        <>
          <Sparkles className="h-3.5 w-3.5 text-[#333333]" strokeWidth={1.9} />
          <span>Tidy</span>
        </>
      )}
    </button>
  );
}
