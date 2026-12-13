"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, FileText, Globe, Repeat, Tag } from "lucide-react";
import { CategoryManagerDialog, CategoryPicker, FLOATING_EDITOR_Z } from "@/components/category-picker";
import { useEscapeLayer } from "@/lib/use-escape-layer";
import { useCategoryPalette } from "@/lib/user-categories-store";
import { openStatementViewer } from "@/lib/open-statement-viewer";
import { CardNetworkLogo } from "@/components/card-network-logo";
import { TransactionCategoryIcon } from "@/components/transaction-category-icon";
import {
  accountKindSubtitleLabel,
  cardNetworkLabel,
  formatMaskedNumber,
  TRANSACTION_SUBTITLE_SEPARATOR,
} from "@/lib/format";
import { countryDisplayName, flagEmoji, transactionTypeLabel } from "@/lib/transaction-flags";
import { dispatchTransactionsChanged } from "@/lib/notify-transactions-changed";
import { transactionDisplayName, transactionMerchantKey } from "@/lib/transaction-merchant-key";
import { cn } from "@/lib/utils";

function EditorSaveButton({
  onClick,
  disabled = false,
  className,
}: {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "ml-auto inline-flex h-5 shrink-0 items-center rounded-md px-2 text-[9px] font-semibold transition-colors",
        disabled
          ? "cursor-not-allowed bg-chart-muted text-muted-foreground/40"
          : "cursor-pointer bg-[#0BC18D] text-[#04281c] hover:bg-[#14d9a0]",
        className,
      )}
    >
      Save
    </button>
  );
}

export interface TransactionRowData {
  id: string;
  postedDate: string;
  rawDescription: string;
  referenceId: string | null;
  merchantName: string | null;
  baseAmount: string;
  baseCurrency: string;
  foreignAmount: string | null;
  foreignCurrency: string | null;
  implicitFxRate: string | null;
  implicitFxSpreadBps: string | null;
  categoryId: number | null;
  categoryConfidence: string | null;
  categoryName: string | null;
  subcategoryName: string | null;
  countryIso: string | null;
  isRecurring: boolean;
  warningFlag: boolean;
  aiConfidence: string | null;
  balanceAfter: string | null;
  accountId: string;
  statementId: number | null;
  accountType: string | null;
  accountCardNetwork: string | null;
  accountMaskedNumber: string | null;
  accountInstitutionName: string | null;
  accountName: string | null;
  statementFileName: string | null;
  statementPeriodStart: string | null;
  statementPeriodEnd: string | null;
  note: string | null;
  label: string | null;
}

export interface TransactionTableUserSubcategory {
  id: number;
  name: string;
}

export interface TransactionTableUserCategory {
  id: number;
  name: string;
  color: string | null;
  subcategories: TransactionTableUserSubcategory[];
}

export const TRANSACTION_TABLE_ROW_GRID =
  "sm:grid-cols-[auto_minmax(13rem,1.25fr)_minmax(4rem,5.25rem)_minmax(12rem,18.75rem)_minmax(9.25rem,11rem)_3.75rem_minmax(7rem,0.75fr)_3.5rem]";

export { FLOATING_EDITOR_Z };

/** Account details for the hover tooltip, including the account kind. */
function transactionSourceSubtitleTitle(txn: TransactionRowData): string {
  const network = txn.accountCardNetwork?.trim().toLowerCase() || null;
  const kind = accountKindSubtitleLabel(txn.accountType, network);
  const masked = formatMaskedNumber(txn.accountMaskedNumber);
  const net = cardNetworkLabel(network);
  const bank =
    (txn.accountInstitutionName?.trim() || txn.accountName?.trim() || "") || null;

  const mid =
    masked && net ? `${net} ${masked}` : masked || null;
  const parts = [kind, mid, bank].filter(Boolean) as string[];
  return parts.join(TRANSACTION_SUBTITLE_SEPARATOR);
}

function TransactionSourceSubtitle({ txn }: { txn: TransactionRowData }) {
  const network = txn.accountCardNetwork?.trim().toLowerCase() || null;
  const kind = accountKindSubtitleLabel(txn.accountType, network);
  const showKind = Boolean(kind) && txn.accountType !== "credit";
  const masked = formatMaskedNumber(txn.accountMaskedNumber);
  const bank =
    (txn.accountInstitutionName?.trim() || txn.accountName?.trim() || "") || null;
  const showLogo =
    Boolean(masked) && Boolean(network) && network !== "unknown";

  if (!showKind && !showLogo && !masked && !bank) return null;

  const title = transactionSourceSubtitleTitle(txn);
  const sep = (
    <span className="inline-block shrink-0" aria-hidden>
      {TRANSACTION_SUBTITLE_SEPARATOR}
    </span>
  );
  const hasCard = showLogo || Boolean(masked);

  return (
    <span
      className="inline-flex min-w-0 shrink-[40] items-center overflow-hidden text-[9px] leading-none text-muted-foreground"
      title={title}
      aria-label={title}
    >
      {showKind ? <span className="shrink-0 whitespace-nowrap">{kind}</span> : null}
      {showKind && (hasCard || bank) ? sep : null}
      {showLogo ? <CardNetworkLogo network={network} className="relative top-px shrink-0" /> : null}
      {masked ? (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-mono tabular-nums tracking-tight",
            showLogo && "ml-1",
          )}
        >
          {masked}
        </span>
      ) : null}
      {bank ? (
        <>
          {(showKind || hasCard) ? sep : null}
          <span className="min-w-0 truncate whitespace-nowrap">{bank}</span>
        </>
      ) : null}
    </span>
  );
}

export function FlagsCell({
  countryIso,
  isRecurring,
  hasFx,
}: {
  countryIso: string | null;
  isRecurring: boolean;
  hasFx: boolean;
}) {
  const name = countryDisplayName(countryIso);
  const flag = flagEmoji(countryIso);
  const typeLine = transactionTypeLabel(isRecurring, hasFx);
  const countryLine = name
    ? `${name}${countryIso ? ` (${countryIso.toUpperCase()})` : ""}`
    : null;
  const tooltip = [countryLine, `Transaction: ${typeLine}`].filter(Boolean).join(" · ");

  return (
    <div className="hidden h-full w-full sm:flex items-center justify-center">
      <div
        className="group relative flex cursor-default items-center justify-center gap-1.5 px-1 py-0.5"
        aria-label={tooltip}
      >
        {flag ? (
          <span className="text-[1.05rem] leading-none select-none" aria-hidden>
            {flag}
          </span>
        ) : (
          <span className="flex h-5 w-5 items-center justify-center rounded bg-chart-muted text-[9px] text-muted-foreground/80">
            —
          </span>
        )}
        {isRecurring && <Repeat className="h-3 w-3 shrink-0 text-[#AD74FF]" aria-hidden />}
        {hasFx && <Globe className="h-3 w-3 shrink-0 text-[#AD74FF]/70" aria-hidden />}

        <div className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 w-max max-w-[min(240px,calc(100vw-2rem))] -translate-x-1/2 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <div className="rounded-lg border border-chart-border bg-popover px-2.5 py-2 text-left text-[10px] leading-snug text-foreground shadow-xl backdrop-blur-md">
            {countryLine && <p className="font-medium text-white">{countryLine}</p>}
            <p className={cn("text-foreground", countryLine && "mt-1")}>
              <span className="text-muted-foreground">Type: </span>
              {typeLine}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const LABEL_MAX_LEN = 20;
const LABEL_SUGGEST_MAX = 100;

export function TransactionLabelCell({
  transactionId,
  merchantName,
  rawDescription,
  value,
  onSaved,
  allLabels,
}: {
  transactionId: string;
  merchantName: string | null;
  rawDescription: string;
  value: string | null;
  onSaved: (id: string, label: string | null, scope: "this" | "merchant", merchantName: string | null) => void;
  allLabels: string[];
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const merchantMatchKey = transactionMerchantKey(merchantName, rawDescription);
  const hasMerchantName = merchantMatchKey.length > 0;
  const defaultScope = hasMerchantName ? "merchant" : "this";
  const [scope, setScope] = useState<"this" | "merchant">(defaultScope);
  const effectiveScope = scope === "merchant" && !hasMerchantName ? "this" : scope;
  const inputRef = useRef<HTMLInputElement>(null);
  /** Stays in the table cell; used to position the portaled editor above all columns. */
  const anchorRef = useRef<HTMLDivElement>(null);
  const skipBlurPersistRef = useRef(false);
  const [panelRect, setPanelRect] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const LABEL_EDITOR_Z = FLOATING_EDITOR_Z;

  useEffect(() => {
    if (!editing) {
      setDraft(value ?? "");
      setScope(defaultScope);
      setPanelRect(null);
    }
  }, [value, editing, defaultScope]);

  const filteredSuggestions = useMemo(() => {
    const selfNorm = (value ?? "").trim().toLowerCase();
    const q = draft.trim().toLowerCase();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of allLabels) {
      const l = raw.trim();
      if (!l) continue;
      if (l.toLowerCase() === selfNorm) continue;
      if (q && !l.toLowerCase().includes(q)) continue;
      const key = l.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(l);
    }
    out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return out.slice(0, LABEL_SUGGEST_MAX);
  }, [allLabels, value, draft]);

  const updatePanelPosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el || !editing) {
      setPanelRect(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const MARGIN = 8;
    const width = Math.max(240, Math.min(Math.max(rect.width, 240), window.innerWidth - 2 * MARGIN));
    const left = Math.max(MARGIN, Math.min(rect.left, window.innerWidth - width - MARGIN));
    const top = Math.max(MARGIN, rect.top);
    const maxHeight = Math.min(420, Math.max(140, window.innerHeight - top - MARGIN));
    const next = { top, left, width, maxHeight };
    setPanelRect((prev) => {
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.maxHeight === next.maxHeight
      ) {
        return prev;
      }
      return next;
    });
  }, [editing]);

  useLayoutEffect(() => {
    updatePanelPosition();
  }, [updatePanelPosition, draft, filteredSuggestions.length, scope]);

  useEffect(() => {
    if (!editing) return;
    const onWin = () => updatePanelPosition();
    window.addEventListener("resize", onWin);
    window.addEventListener("scroll", onWin, true);
    return () => {
      window.removeEventListener("resize", onWin);
      window.removeEventListener("scroll", onWin, true);
    };
  }, [editing, updatePanelPosition]);

  const persistWith = async (labelRaw: string, closeEditor = true) => {
    const trimmed = labelRaw.trim().slice(0, LABEL_MAX_LEN);
    const next = trimmed === "" ? null : trimmed;
    const prev = (value ?? "").trim().slice(0, LABEL_MAX_LEN) || null;
    if (next === prev) {
      if (closeEditor) setEditing(false);
      return;
    }
    try {
      const res = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId,
          label: trimmed,
          labelApplyScope: effectiveScope,
          labelMerchantName: effectiveScope === "merchant" ? merchantMatchKey : undefined,
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { label?: string | null };
        onSaved(transactionId, json.label ?? next, effectiveScope, merchantMatchKey || null);
        dispatchTransactionsChanged();
      }
    } finally {
      if (closeEditor) setEditing(false);
    }
  };

  const persistDraft = () => void persistWith(draft, true);

  useEscapeLayer(editing, () => {
    setDraft(value ?? "");
    setEditing(false);
  });

  const editorPortal =
    editing && panelRect && typeof document !== "undefined"
      ? createPortal(
          <div
            data-label-editor-floating
            className="tx-popover flex flex-col gap-1.5 overflow-y-auto p-2"
            style={{
              position: "fixed",
              top: panelRect.top,
              left: panelRect.left,
              width: panelRect.width,
              maxHeight: panelRect.maxHeight,
              zIndex: LABEL_EDITOR_Z,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              type="text"
              autoFocus
              maxLength={LABEL_MAX_LEN}
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, LABEL_MAX_LEN))}
              onBlur={(e) => {
                if (skipBlurPersistRef.current) return;
                if (e.relatedTarget?.closest("[data-label-editor-floating]")) return;
                persistDraft();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setDraft(value ?? "");
                  setEditing(false);
                }
              }}
              className="w-full min-w-0 rounded-md border border-chart-border bg-chart-muted px-1.5 py-1 font-mono text-[11px] tabular-nums text-foreground outline-none focus:border-[#0BC18D]/60 focus:ring-1 focus:ring-[#0BC18D]/30"
              placeholder="Label…"
              aria-label="Transaction label"
              aria-expanded={filteredSuggestions.length > 0}
            />
            <div
              className="flex flex-wrap items-center gap-1.5"
              data-label-toggle
            >
              <span className="shrink-0 text-[9px] text-muted-foreground/80">Update for:</span>
              <div className="inline-flex h-[20px] shrink-0 rounded-full border border-chart-border bg-chart-muted p-px text-[9px] font-medium">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setScope("this")}
                  className={cn(
                    "rounded-full px-2 transition-colors whitespace-nowrap cursor-pointer",
                    effectiveScope === "this"
                      ? "bg-[#0BC18D]/20 text-[#0BC18D]"
                      : "text-muted-foreground hover:text-muted-foreground",
                  )}
                >
                  This item
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
              onClick={() => { if (hasMerchantName) setScope("merchant"); }}
                  className={cn(
                    "rounded-full px-2 transition-colors whitespace-nowrap",
                    !hasMerchantName
                      ? "text-muted-foreground/40 cursor-not-allowed"
                      : effectiveScope === "merchant"
                        ? "bg-[#0BC18D]/20 text-[#0BC18D] cursor-pointer"
                        : "text-muted-foreground hover:text-muted-foreground cursor-pointer",
                  )}
                  title={hasMerchantName ? "Apply to matching merchant names" : "This transaction has no saved merchant name"}
                >
                  All with this name
                </button>
              </div>
              <EditorSaveButton onClick={persistDraft} />
            </div>
            {filteredSuggestions.length > 0 ? (
              <div
                data-label-suggest
                role="listbox"
                aria-label="Existing labels"
                className="min-h-0 border-t border-chart-border pt-1.5"
              >
                <ul className="max-h-[min(200px,35vh)] overflow-y-auto overscroll-contain px-0.5">
                  {filteredSuggestions.map((lbl) => (
                    <li key={lbl}>
                      <button
                        type="button"
                        role="option"
                        className="w-full cursor-pointer rounded-md px-2 py-1.5 text-left font-mono text-[11px] text-foreground outline-none hover:bg-chart-hover focus-visible:bg-white/[0.1] focus-visible:ring-1 focus-visible:ring-[#0BC18D]/40"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          skipBlurPersistRef.current = true;
                          setDraft(lbl);
                          void persistWith(lbl, true).finally(() => {
                            skipBlurPersistRef.current = false;
                          });
                        }}
                      >
                        <Tag className="mr-1.5 inline h-3 w-3 -translate-y-px text-muted-foreground/60" aria-hidden />
                        {lbl}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      ref={anchorRef}
      className="min-w-0 w-full max-w-full"
      onClick={(e) => e.stopPropagation()}
    >
      {editorPortal}
      {editing ? (
        <div
          className="min-h-[4.5rem] w-full rounded-md border border-dashed border-chart-border bg-white/[0.02]"
          aria-hidden
        />
      ) : (
        <button
          type="button"
          onClick={() => setEditing(true)}
          data-cell-trigger="label"
          aria-label="Add or edit label"
          className={cn(
            "w-full max-w-full truncate text-left font-mono text-[11px] tabular-nums transition-[background-color,border-color,box-shadow]",
            value?.trim()
              ? "truncate whitespace-nowrap rounded-md px-1.5 py-0.5 text-foreground hover:bg-chart-muted"
              : "h-6 rounded-full bg-white/[0.015] px-3 hover:bg-chart-muted",
          )}
        >
          {value?.trim() ? value : null}
        </button>
      )}
    </div>
  );
}

export function TransactionNoteCell({
  transactionId,
  merchantName,
  rawDescription,
  value,
  onSaved,
}: {
  transactionId: string;
  merchantName: string | null;
  rawDescription: string;
  value: string | null;
  onSaved: (id: string, note: string | null, scope: "this" | "merchant", merchantName: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [scope, setScope] = useState<"this" | "merchant">("this");
  const merchantMatchKey = transactionMerchantKey(merchantName, rawDescription);
  const hasMerchantName = merchantMatchKey.length > 0;
  const effectiveScope = scope === "merchant" && !hasMerchantName ? "this" : scope;

  useEffect(() => {
    if (!editing) { setDraft(value ?? ""); setScope("this"); }
  }, [value, editing]);

  useEscapeLayer(editing, () => {
    setDraft(value ?? "");
    setEditing(false);
  });

  const persist = async () => {
    const trimmed = draft.trim();
    const next = trimmed === "" ? null : trimmed;
    const prev = (value ?? "").trim() || null;
    if (next === prev) {
      setEditing(false);
      return;
    }
    try {
      const res = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId,
          note: trimmed,
          noteApplyScope: effectiveScope,
          noteMerchantName: effectiveScope === "merchant" && merchantMatchKey ? merchantMatchKey : undefined,
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { note?: string | null };
        onSaved(transactionId, json.note ?? next, effectiveScope, merchantMatchKey || null);
        dispatchTransactionsChanged();
      }
    } finally {
      setEditing(false);
    }
  };

  return (
    <div
      className="min-w-0 w-full"
      onClick={(e) => e.stopPropagation()}
    >
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <div className="relative w-full" data-note-editor data-note-toggle>
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={(e) => {
                if (e.relatedTarget?.closest("[data-note-toggle]")) return;
                void persist();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setDraft(value ?? "");
                  setEditing(false);
                }
              }}
              rows={2}
              className="w-full min-h-[2.25rem] resize-y rounded-md border border-chart-border bg-chart-muted py-1 pl-1.5 pr-12 text-[11px] leading-snug text-foreground placeholder:text-muted-foreground/80 outline-none focus:border-[#0BC18D]/60 focus:ring-1 focus:ring-[#0BC18D]/30"
              placeholder="Note…"
              aria-label="Transaction note"
            />
            <EditorSaveButton className="absolute right-1 top-1" onClick={() => void persist()} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5" data-note-toggle>
            <span className="shrink-0 text-[9px] text-muted-foreground/80">Update for:</span>
            <div className="inline-flex h-[20px] rounded-full border border-chart-border bg-chart-muted p-px text-[9px] font-medium">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setScope("this")}
                className={cn(
                  "rounded-full px-2 transition-colors whitespace-nowrap cursor-pointer",
                  scope === "this"
                    ? "bg-[#0BC18D]/20 text-[#0BC18D]"
                    : "text-muted-foreground hover:text-muted-foreground",
                )}
              >
                This item
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { if (hasMerchantName) setScope("merchant"); }}
                className={cn(
                  "rounded-full px-2 transition-colors whitespace-nowrap",
                  !hasMerchantName
                    ? "text-muted-foreground/40 cursor-not-allowed"
                    : effectiveScope === "merchant"
                      ? "bg-[#0BC18D]/20 text-[#0BC18D] cursor-pointer"
                      : "text-muted-foreground hover:text-muted-foreground cursor-pointer",
                )}
                title={hasMerchantName ? "Apply to matching merchant names" : "This transaction has no saved merchant name"}
              >
                All with this name
              </button>
            </div>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setEditing(true)}
          data-cell-trigger="note"
          aria-label="Add or edit note"
          className={cn(
            "w-full max-w-full text-left text-[11px] leading-snug transition-[background-color,border-color,box-shadow]",
            value?.trim()
              ? "truncate whitespace-nowrap rounded-md px-1.5 py-0.5 text-foreground hover:bg-chart-muted"
              : "h-6 rounded-full bg-white/[0.015] px-3 hover:bg-chart-muted",
          )}
          title={value?.trim() || undefined}
        >
          {value?.trim() ? <span className="block truncate">{value}</span> : null}
        </button>
      )}
    </div>
  );
}

export function MerchantNameEditor({
  txn,
  onSaved,
}: {
  txn: TransactionRowData;
  onSaved: (id: string, newName: string | null, applyAll: boolean, oldName: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(txn.merchantName ?? "");
  const [applyAll, setApplyAll] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(txn.merchantName ?? "");
  }, [txn.merchantName, editing]);

  useEffect(() => {
    if (editing) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing]);

  useEscapeLayer(editing, () => {
    setDraft(txn.merchantName ?? "");
    setEditing(false);
  });

  const save = useCallback(() => {
    if (savingRef.current) return;
    const trimmed = draft.trim().toLowerCase();
    const oldTrimmed = (txn.merchantName ?? "").trim().toLowerCase();
    if (!trimmed || trimmed === oldTrimmed) {
      setEditing(false);
      return;
    }
    savingRef.current = true;
    onSaved(txn.id, trimmed, applyAll, txn.merchantName);
    setEditing(false);
    savingRef.current = false;
  }, [draft, txn.merchantName, txn.id, applyAll, onSaved]);

  if (!editing) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        {txn.statementId != null && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openStatementViewer({
                statementId: txn.statementId!,
                fileName: txn.statementFileName,
              });
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/80 transition-colors hover:bg-[#0BC18D]/10 hover:text-[#0BC18D]"
            title={txn.statementFileName ? `View source statement: ${txn.statementFileName}` : "View source statement"}
            aria-label="View statement"
          >
            <FileText className="h-3 w-3 shrink-0" aria-hidden />
          </button>
        )}
        <div
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-hidden rounded-md py-0.5 -my-0.5 pr-1 ring-0 transition-[box-shadow,background] hover:bg-chart-muted hover:ring-1 hover:ring-chart-border"
          onClick={(e) => {
            e.stopPropagation();
            setEditing(true);
            setApplyAll(true);
          }}
        >
          <p className="min-w-0 shrink truncate text-xs font-medium text-foreground">
            {transactionDisplayName(txn.merchantName, txn.rawDescription)}
          </p>
          <TransactionSourceSubtitle txn={txn} />
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-w-0 space-y-1.5"
      data-merchant-editor
      onClick={(e) => e.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); save(); }
          if (e.key === "Escape") { e.preventDefault(); setDraft(txn.merchantName ?? ""); setEditing(false); }
        }}
        className="w-full min-w-0 rounded-md border border-chart-border bg-chart-muted px-2 py-1 text-xs font-medium text-foreground outline-none focus:border-[#0BC18D]/60 focus:ring-1 focus:ring-[#0BC18D]/30"
        aria-label="Merchant name"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-[9px] text-muted-foreground/80">Apply to:</span>
        <div className="inline-flex h-[22px] rounded-full border border-chart-border bg-chart-muted p-px text-[9px] font-medium">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setApplyAll(true)}
            className={cn(
              "rounded-full px-2 transition-colors whitespace-nowrap cursor-pointer",
              applyAll
                ? "bg-[#0BC18D]/20 text-[#0BC18D]"
                : "text-muted-foreground hover:text-muted-foreground",
            )}
          >
            All with this name
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setApplyAll(false)}
            className={cn(
              "rounded-full px-2 transition-colors whitespace-nowrap cursor-pointer",
              !applyAll
                ? "bg-[#0BC18D]/20 text-[#0BC18D]"
                : "text-muted-foreground hover:text-muted-foreground",
            )}
          >
            Only this
          </button>
        </div>
        <EditorSaveButton onClick={save} />
      </div>
    </div>
  );
}

/* ═══════════════════════ CATEGORY CELL EDITOR ═════════════════════════ */

export function CategoryCellEditor({
  txn,
  onSaved,
}: {
  txn: TransactionRowData;
  /** Kept for callers; the menu reads the shared category list so it is always current. */
  userCategories?: TransactionTableUserCategory[];
  onSaved: (
    txnId: string,
    categoryId: number,
    scope: "this" | "merchant" | "label",
    merchantName: string | null,
    label: string | null,
    resolvedCategoryName: string | null,
    resolvedSubcategoryName: string | null,
  ) => void;
}) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [scope, setScope] = useState<"merchant" | "label" | "this">("merchant");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const palette = useCategoryPalette();

  const hasLabel = Boolean(txn.label?.trim());
  const bulkMatchName = transactionDisplayName(txn.merchantName, txn.rawDescription);
  const merchantMatchKey = transactionMerchantKey(txn.merchantName, txn.rawDescription);
  const canBulkByName = merchantMatchKey.length > 0;
  const applyScope =
    scope === "merchant" && canBulkByName ? "merchant" : scope === "label" && hasLabel ? "label" : "this";

  const close = useCallback(() => setOpen(false), []);

  const pick = (id: number, categoryName: string | null, subcategoryName: string | null) => {
    onSaved(txn.id, id, applyScope, merchantMatchKey || null, txn.label, categoryName, subcategoryName);
    setOpen(false);
  };

  const uncategorized = !txn.categoryName;
  const color = palette.sub(txn.categoryName, txn.subcategoryName);
  const title = txn.subcategoryName
    ? `${txn.categoryName ?? "Uncategorized"} · ${txn.subcategoryName}`
    : (txn.categoryName ?? "Uncategorized");

  const scopePill = (active: boolean, enabled: boolean) =>
    cn(
      "max-w-[9.5rem] truncate rounded-full px-2 py-0.5 transition-colors whitespace-nowrap",
      !enabled
        ? "cursor-not-allowed text-muted-foreground/40"
        : active
          ? "cursor-pointer bg-[#0BC18D]/20 text-[#0BC18D]"
          : "cursor-pointer text-muted-foreground hover:text-foreground",
    );

  const scopeHeader = (
    <div className="flex items-center gap-1.5">
      <span className="shrink-0 text-[9px] text-muted-foreground/80">Apply to:</span>
      <div className="inline-flex min-h-[22px] min-w-0 gap-0.5 rounded-full border border-chart-border bg-chart-muted p-0.5 text-[9px] font-medium">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (canBulkByName) setScope("merchant");
          }}
          disabled={!canBulkByName}
          className={scopePill(applyScope === "merchant", canBulkByName)}
          title={
            canBulkByName
              ? `All transactions named “${bulkMatchName.length > 48 ? `${bulkMatchName.slice(0, 48)}…` : bulkMatchName}”`
              : "No merchant or description to match"
          }
        >
          All with this name
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (hasLabel) setScope("label");
          }}
          disabled={!hasLabel}
          className={scopePill(applyScope === "label", hasLabel)}
          title={hasLabel ? `All transactions labeled ${txn.label}` : "No label assigned"}
        >
          {hasLabel ? txn.label : "No label"}
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setScope("this")}
          className={scopePill(applyScope === "this", true)}
        >
          Only this
        </button>
      </div>
      <EditorSaveButton
        disabled={txn.categoryId == null}
        onClick={() => {
          if (txn.categoryId != null) pick(txn.categoryId, txn.categoryName, txn.subcategoryName);
        }}
      />
    </div>
  );

  return (
    <div className="relative min-w-0 w-full" onClick={(e) => e.stopPropagation()}>
      {open ? (
        <CategoryPicker
          anchor={anchor}
          currentCategoryId={txn.categoryId}
          onPick={pick}
          onClose={close}
          onManage={() => {
            setOpen(false);
            setManaging(true);
          }}
          header={scopeHeader}
        />
      ) : null}
      {managing ? <CategoryManagerDialog onClose={() => setManaging(false)} /> : null}
      <button
        ref={setAnchor}
        type="button"
        data-cell-trigger="category"
        data-open={open}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) setScope(canBulkByName ? "merchant" : "this");
          setOpen((value) => !value);
        }}
        title={title}
        className={cn(
          "cat-chip group/cat flex min-w-0 w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-[10px] py-[3px] pl-[3px] pr-1.5",
          uncategorized && "!bg-transparent !shadow-none outline-dashed outline-1 -outline-offset-1 outline-[#ECAA0B]/45",
        )}
        style={{ "--cc": color } as CSSProperties}
      >
        <TransactionCategoryIcon
          categoryName={txn.categoryName}
          subcategoryName={txn.subcategoryName}
          size="xs"
          color={color}
        />
        <span className="min-w-0 flex-1 truncate text-left text-[12px] leading-none">
          {uncategorized ? (
            <span className="text-[#ECAA0B]">Categorize</span>
          ) : (
            <>
              <span className="text-foreground">{txn.categoryName}</span>
              {txn.subcategoryName ? <span className="cat-ink"> · {txn.subcategoryName}</span> : null}
            </>
          )}
        </span>
        <ChevronDown
          className={cn(
            "h-3 w-3 shrink-0 transition-[transform,opacity]",
            open ? "rotate-180 opacity-100" : "opacity-0 group-hover/cat:opacity-70",
          )}
        />
      </button>
    </div>
  );
}
