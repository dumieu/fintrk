"use client";

import { Loader2, Pin, Trash2, X } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { QuickNoteRichEditor } from "@/components/quick-note/quick-note-editor";
import { QUICK_NOTE_BODY_MAX, type UserQuickNote } from "@/lib/quick-note/constants";
import { quickNoteHtmlToPlain } from "@/lib/quick-note/sanitize-html";
import { isScratchpadPinned, subscribeScratchpadPin, toggleScratchpadPin } from "@/lib/quick-note/scratchpad-pin";

function formatUpdatedAt(iso: string | null): string {
  if (!iso) return "Not saved yet";
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  } catch {
    return "Saved";
  }
}

/** Gold scratch sheet that fills the scratchpad drawer. */
export function QuickNoteSheet({
  note,
  ready,
  syncing,
  error,
  onChangeBody,
  onClear,
  onClose,
}: {
  note: UserQuickNote;
  ready: boolean;
  syncing: boolean;
  error: string | null;
  onChangeBody: (html: string) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const plainLen = useMemo(() => quickNoteHtmlToPlain(note.body).length, [note.body]);
  const hasContent = plainLen > 0;
  const pinned = useSyncExternalStore(subscribeScratchpadPin, isScratchpadPinned, () => false);
  const pinLabel = pinned ? "Unpin drawer" : "Pin drawer open";

  return (
    <div className="quick-note-sheet flex h-full min-h-0 flex-col overflow-hidden">
      <div className="quick-note-sheet-toolbar flex shrink-0 items-center gap-2 border-b border-[#e8d48a]/60 bg-[#fff6cc] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#9a7824]">Quick Note</p>
          <p className="truncate text-[11px] text-[#6b5618]/80">
            {formatUpdatedAt(note.updatedAt)}
            {syncing ? " · Saving…" : note.updatedAt ? " · Auto-saved" : ""}
          </p>
        </div>
        {!ready ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#8a6d1a]/80" aria-hidden /> : null}
        {error ? <span className="hidden max-w-[6rem] truncate text-[10px] text-[#7a6218]/90 sm:inline">{error}</span> : null}
        <button
          type="button"
          onClick={onClear}
          disabled={!hasContent || syncing}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[#6b5618] transition hover:bg-[#f5e6a8]/80 disabled:opacity-35"
          aria-label="Clear note"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Clear</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#6b5618] transition hover:bg-[#f5e6a8]/80"
          aria-label="Close note"
        >
          <X className="h-4 w-4" />
        </button>
        <button
          type="button"
          className="drawer-pin drawer-pin--paper"
          data-pinned={pinned ? "" : undefined}
          aria-pressed={pinned}
          aria-label={pinLabel}
          title={pinLabel}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            toggleScratchpadPin();
          }}
        >
          <Pin strokeWidth={2.2} aria-hidden />
        </button>
      </div>

      <QuickNoteRichEditor html={note.body} onChange={onChangeBody} />

      <div className="quick-note-sheet-footer flex shrink-0 items-center justify-between gap-2 border-t border-[#e8d48a]/50 bg-[#fff6cc] px-3 py-2 text-[10px] text-[#7a6218]/75">
        <span>
          {plainLen.toLocaleString()} / {QUICK_NOTE_BODY_MAX.toLocaleString()}
          {plainLen >= QUICK_NOTE_BODY_MAX ? " · Full" : ""}
        </span>
        <span className="hidden font-medium sm:inline">
          {pinned ? "Pinned" : "Click outside to save & close"}
        </span>
      </div>
    </div>
  );
}
