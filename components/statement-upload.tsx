"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import {
  Upload,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  FileText,
  FileSpreadsheet,
  X,
  RotateCw,
  ArrowRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAppHref } from "@/lib/app-base-path";
import {
  pokeIngest,
  rescanStatement,
  startIngestEngine,
  trackStatements,
  useIngest,
  type StatementState,
} from "@/lib/ingest/client-store";
import { describeImport, describeStage, isIngestSummary } from "@/lib/ingest/summary";
import { pdfIsLocked, pool, post, sha256, upload } from "@/lib/ingest/client-upload";

const ACCEPT = ".csv,.xls,.xlsx,.pdf";
const ACCEPTED_EXT = ["csv", "xls", "xlsx", "pdf"];
const MAX_SIZE = 10 * 1024 * 1024;
const FINGERPRINT_AT_ONCE = 4;
const UPLOAD_AT_ONCE = 3;
const STORE_KEY = "fintrk:imports:v2";
const STORE_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * checking   fingerprinting the file and asking the server if it is new
 * uploading  sending it
 * tracking   in the import queue; the server row says the rest
 * duplicate  these exact bytes were imported before
 * rejected   not sent, with the reason
 */
type Phase = "checking" | "uploading" | "tracking" | "duplicate" | "rejected";

interface Item {
  key: string;
  fileName: string;
  size: number;
  phase: Phase;
  note: string | null;
  statementId: number | null;
  /** A newer version of a file imported before. */
  updated: boolean;
}

const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const extOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function loadSaved(): Item[] {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const saved = JSON.parse(raw) as { at: number; items: Item[] };
    if (!Array.isArray(saved.items) || Date.now() - saved.at > STORE_TTL_MS) return [];
    return saved.items.filter((item) => typeof item?.statementId === "number" && typeof item.fileName === "string");
  } catch {
    return [];
  }
}

function save(items: Item[]) {
  try {
    const keep = items.filter((item) => item.statementId != null && (item.phase === "tracking" || item.phase === "duplicate"));
    if (keep.length === 0) sessionStorage.removeItem(STORE_KEY);
    else sessionStorage.setItem(STORE_KEY, JSON.stringify({ at: Date.now(), items: keep }));
  } catch {
    // Storage full or blocked: the list simply does not survive a reload.
  }
}

type Tone = "busy" | "ok" | "warn" | "bad" | "idle";

type View = {
  tone: Tone;
  text: string;
  detail: string | null;
  action: "rescan" | "retry" | null;
  added: number;
};

/** What one row says, from what this tab knows and what the server reports. */
function viewOf(item: Item, row: StatementState | undefined): View {
  const base = { detail: null, action: null, added: 0 } as const;
  switch (item.phase) {
    case "checking":
      return { ...base, tone: "busy", text: "Checking" };
    case "uploading":
      return { ...base, tone: "busy", text: "Uploading" };
    case "rejected":
      return { ...base, tone: "bad", text: item.note ?? "Could not be imported." };
    case "duplicate":
      return {
        ...base,
        tone: item.note ? "bad" : "idle",
        text: item.note ?? "Already imported. Nothing new.",
        action: item.statementId != null ? "rescan" : null,
      };
    case "tracking": {
      if (!row || row.status === "uploaded" || row.status === "processing") {
        return { ...base, tone: "busy", text: row ? describeStage(row.status, row.stage, row.attempts) : "Waiting" };
      }
      if (row.status === "failed") {
        return { ...base, tone: "bad", text: item.note ?? row.aiError ?? "Could not be imported.", action: "retry" };
      }
      const said = describeImport(row.summary, { imported: row.transactionsImported, duplicate: row.transactionsDuplicate });
      return {
        tone: said.attention ? "warn" : "ok",
        text: said.headline,
        detail: said.details.join(" · ") || null,
        action: null,
        added: isIngestSummary(row.summary) ? row.summary.added : (row.transactionsImported ?? 0),
      };
    }
  }
}

const TONE_TEXT: Record<Tone, string> = {
  busy: "text-[#AD74FF]",
  ok: "text-[#0BC18D]",
  warn: "text-[#ECAA0B]",
  bad: "text-[#FF6F69]",
  idle: "text-muted-foreground",
};

const TONE_BG: Record<Tone, string> = {
  busy: "bg-[#AD74FF]/10",
  ok: "bg-[#0BC18D]/10",
  warn: "bg-[#ECAA0B]/10",
  bad: "bg-[#FF6F69]/10",
  idle: "bg-chart-muted/40",
};

function ToneIcon({ tone, fileName }: { tone: Tone; fileName: string }) {
  if (tone === "busy") return <Loader2 className="h-4 w-4 animate-spin text-[#AD74FF]" />;
  if (tone === "ok") return <CheckCircle2 className="h-4 w-4 text-[#0BC18D]" />;
  if (tone === "warn") return <AlertTriangle className="h-4 w-4 text-[#ECAA0B]" />;
  if (tone === "bad") return <AlertCircle className="h-4 w-4 text-[#FF6F69]" />;
  return fileName.toLowerCase().endsWith(".pdf") ? (
    <FileText className="h-4 w-4 text-muted-foreground" />
  ) : (
    <FileSpreadsheet className="h-4 w-4 text-muted-foreground" />
  );
}

export function StatementUpload() {
  const [items, setItems] = useState<Item[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  /** Content hash of every file in the list, so the same file is not sent twice at once. */
  const inList = useRef(new Map<string, { key: string; fileName: string }>());
  const itemsRef = useRef<Item[]>([]);
  const restored = useRef(false);
  const ingest = useIngest();
  const transactionsHref = useAppHref("/transactions");

  useEffect(() => startIngestEngine(), []);

  // Imports started before a reload are still in the queue: show them again.
  useEffect(() => {
    const saved = loadSaved();
    if (saved.length === 0) {
      restored.current = true;
      return;
    }
    trackStatements(saved.map((item) => item.statementId as number));
    const frame = requestAnimationFrame(() => {
      restored.current = true;
      setItems((current) => (current.length === 0 ? saved : current));
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    itemsRef.current = items;
    // Not before the saved list is back, or an empty list would overwrite it.
    if (restored.current) save(items);
  }, [items]);

  const patch = useCallback((key: string, change: Partial<Item>) => {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }, []);

  const forget = useCallback((keys: Set<string>) => {
    for (const [hash, entry] of inList.current) if (keys.has(entry.key)) inList.current.delete(hash);
    setItems((current) => current.filter((item) => !keys.has(item.key)));
  }, []);

  const addFiles = useCallback(
    async (list: FileList | File[]) => {
      const fresh: { key: string; file: File; ext: string }[] = [];
      const rows: Item[] = [];
      for (const file of Array.from(list)) {
        const key = newKey();
        const ext = extOf(file.name);
        const row: Item = { key, fileName: file.name, size: file.size, phase: "checking", note: null, statementId: null, updated: false };
        if (!ACCEPTED_EXT.includes(ext)) rows.push({ ...row, phase: "rejected", note: "Not a PDF, CSV, XLS or XLSX file." });
        else if (file.size === 0) rows.push({ ...row, phase: "rejected", note: "This file is empty." });
        else if (file.size > MAX_SIZE) rows.push({ ...row, phase: "rejected", note: "Over 10 MB. Split the export and drop the parts." });
        else {
          rows.push(row);
          fresh.push({ key, file, ext });
        }
      }
      if (rows.length === 0) return;
      setItems((current) => [...current, ...rows]);

      // 1. Fingerprint each file by its content. Names and dates prove nothing.
      const ready: { key: string; file: File; ext: string; hash: string }[] = [];
      await pool(fresh, FINGERPRINT_AT_ONCE, async ({ key, file, ext }) => {
        try {
          const hash = await sha256(file);
          const twin = inList.current.get(hash);
          if (twin) {
            const twinItem = itemsRef.current.find((item) => item.key === twin.key);
            if (twinItem && (twinItem.phase === "checking" || twinItem.phase === "uploading")) {
              patch(key, { phase: "rejected", note: `Same file as ${twin.fileName}.` });
              return;
            }
            // Dropped again after it finished: the new row replaces the old one.
            if (twinItem) setItems((current) => current.filter((item) => item.key !== twin.key));
          }
          inList.current.set(hash, { key, fileName: file.name });
          if (ext === "pdf" && (await pdfIsLocked(file))) {
            inList.current.delete(hash);
            patch(key, { phase: "rejected", note: "Password-protected. Remove the password and drop it again." });
            return;
          }
          ready.push({ key, file, ext, hash });
        } catch {
          patch(key, { phase: "rejected", note: "Could not read this file." });
        }
      });

      // 2. Ask once which of them the server already has.
      const known = new Map<string, { state?: string; statementId?: number | null }>();
      for (let i = 0; i < ready.length; i += 200) {
        try {
          const body = await post("/api/ingest/check-duplicates", {
            json: { files: ready.slice(i, i + 200).map((r) => ({ hash: r.hash, size: r.file.size, name: r.file.name })) },
          });
          for (const result of (Array.isArray(body.results) ? body.results : []) as { hash: string; state?: string; statementId?: number | null }[]) {
            known.set(result.hash, result);
          }
        } catch {
          // Not fatal: the upload itself is checked again on the server.
        }
      }

      // 3. Send what is new. Importing starts as soon as a file lands.
      await pool(ready, UPLOAD_AT_ONCE, async ({ key, file, ext, hash }) => {
        const seen = known.get(hash);
        if (seen?.statementId && (seen.state === "duplicate" || seen.state === "in_progress")) {
          patch(key, { phase: seen.state === "duplicate" ? "duplicate" : "tracking", statementId: seen.statementId });
          trackStatements([seen.statementId]);
          return;
        }
        patch(key, { phase: "uploading" });
        try {
          const result = await upload(file, ext, hash);
          if (result === "demo") {
            patch(key, { phase: "rejected", note: "Imports are turned off in the demo." });
          } else if (!result) {
            patch(key, { phase: "rejected", note: "Upload failed. Drop the file again." });
          } else if (result.outcome === "too_large") {
            patch(key, { phase: "rejected", note: "Over 10 MB. Split the export and drop the parts." });
          } else if (result.outcome === "empty") {
            patch(key, { phase: "rejected", note: "No rows found in this file." });
          } else if (result.statementId == null) {
            patch(key, { phase: "rejected", note: "Upload failed. Drop the file again." });
          } else {
            patch(key, {
              phase: result.outcome === "duplicate" ? "duplicate" : "tracking",
              statementId: result.statementId,
              updated: result.updated,
            });
            trackStatements([result.statementId]);
            pokeIngest();
            return;
          }
        } catch (err) {
          patch(key, { phase: "rejected", note: err instanceof Error ? err.message : "Upload failed. Drop the file again." });
        }
        // Not accepted: let the same file be dropped again.
        inList.current.delete(hash);
      });
    },
    [patch],
  );

  const rescan = useCallback(
    async (item: Item) => {
      if (item.statementId == null) return;
      setBusyKeys((current) => new Set(current).add(item.key));
      const result = await rescanStatement(item.statementId);
      setBusyKeys((current) => {
        const next = new Set(current);
        next.delete(item.key);
        return next;
      });
      if (result.ok) patch(item.key, { phase: "tracking", note: null });
      else patch(item.key, { note: result.error });
    },
    [patch],
  );

  const views = useMemo(
    () => items.map((item) => ({ item, view: viewOf(item, item.statementId != null ? ingest.rows.get(item.statementId) : undefined) })),
    [items, ingest.rows],
  );

  const busy = views.filter((v) => v.view.tone === "busy").length;
  const attention = views.filter((v) => v.view.tone === "bad").length;
  const finished = views.length - busy;
  const imported = views.filter((v) => v.view.tone === "ok" || v.view.tone === "warn");
  const addedTotal = imported.reduce((sum, v) => sum + v.view.added, 0);

  const clearFinished = useCallback(() => {
    forget(new Set(views.filter((v) => v.view.tone !== "busy").map((v) => v.item.key)));
  }, [forget, views]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        role="button"
        tabIndex={0}
        aria-label="Add statements"
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void addFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        className={cn(
          "relative cursor-pointer rounded-2xl border-2 border-dashed p-6 text-center transition-all duration-300 sm:p-10",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0BC18D]/60",
          isDragging
            ? "scale-[1.02] border-[#0BC18D] bg-[#0BC18D]/5 shadow-[0_0_40px_rgba(11,193,141,0.15)]"
            : "border-chart-border hover:bg-chart-muted",
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = "";
          }}
          className="hidden"
        />

        <motion.div
          animate={isDragging ? { scale: 1.1, y: -4 } : { scale: 1, y: 0 }}
          className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0BC18D]/10"
        >
          <Upload className="h-6 w-6 text-[#0BC18D]" />
        </motion.div>

        <h3 className="mb-1 text-lg font-semibold text-foreground">
          {items.length > 0 ? "Drop more statements" : "Drop statements here"}
        </h3>
        <p className="text-sm text-muted-foreground">Any number of files. Importing starts right away.</p>
        <p className="mt-3 text-[11px] text-muted-foreground">
          PDF, CSV, XLS, XLSX · 10 MB each · Drop a statement again anytime, only what is missing gets added
        </p>
      </motion.div>

      <AnimatePresence>
        {views.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="overflow-hidden rounded-2xl border border-chart-border bg-chart-muted"
          >
            <div className="flex items-center justify-between gap-3 border-b border-chart-border px-5 py-3">
              <p className="text-xs font-medium text-muted-foreground" aria-live="polite">
                {busy > 0 ? (
                  <span className="text-foreground">
                    Importing {finished + 1} of {views.length}
                  </span>
                ) : (
                  <span className="text-foreground">
                    {views.length} {views.length === 1 ? "file" : "files"}
                  </span>
                )}
                {attention > 0 && <span className="ml-2 text-[#FF6F69]">{attention} need attention</span>}
              </p>
              {finished > 0 && (
                <Button
                  type="button"
                  onClick={clearFinished}
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground hover:text-foreground"
                >
                  Clear finished
                </Button>
              )}
            </div>

            <div className="h-0.5 w-full bg-chart-border/40">
              <div
                className="h-full bg-gradient-to-r from-[#0BC18D] to-[#2CA2FF] transition-[width] duration-500"
                style={{ width: `${Math.round((finished / views.length) * 100)}%` }}
              />
            </div>

            <div className="max-h-[min(52vh,28rem)] min-h-0 divide-y divide-border overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable]">
              {views.map(({ item, view }) => (
                <div key={item.key} className="flex items-center gap-3 px-5 py-3">
                  <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", TONE_BG[view.tone])}>
                    <ToneIcon tone={view.tone} fileName={item.fileName} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">
                      {item.fileName}
                      {item.updated && (
                        <span className="ml-2 rounded-full bg-[#2CA2FF]/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#2CA2FF]">
                          Updated file
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] leading-snug">
                      <span className={cn("font-medium", TONE_TEXT[view.tone])}>{view.text}</span>
                      {view.detail && <span className="text-muted-foreground"> · {view.detail}</span>}
                      {view.tone === "busy" && item.phase !== "tracking" && (
                        <span className="text-muted-foreground"> · {formatSize(item.size)}</span>
                      )}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {view.action && (
                      <button
                        type="button"
                        onClick={() => void rescan(item)}
                        disabled={busyKeys.has(item.key)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-[#0BC18D] transition-colors hover:bg-[#0BC18D]/10 disabled:opacity-40"
                      >
                        <RotateCw className={cn("h-3 w-3", busyKeys.has(item.key) && "animate-spin")} />
                        {view.action === "retry" ? "Retry" : "Re-scan"}
                      </button>
                    )}
                    {view.tone !== "busy" && (
                      <button
                        type="button"
                        onClick={() => forget(new Set([item.key]))}
                        aria-label={`Remove ${item.fileName} from this list`}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex min-h-11 items-center justify-between gap-3 border-t border-chart-border px-5 py-2.5">
              {busy > 0 ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AD74FF]" />
                  Safe to leave this page. Importing continues.
                </p>
              ) : imported.length > 0 ? (
                <>
                  <p className="flex items-center gap-2 text-xs text-foreground">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0BC18D]" />
                    {addedTotal > 0
                      ? `${addedTotal.toLocaleString("en-US")} new ${addedTotal === 1 ? "transaction" : "transactions"} from ${imported.length} ${imported.length === 1 ? "statement" : "statements"}.`
                      : "Nothing new. Everything was already in."}
                  </p>
                  {addedTotal > 0 && (
                    <Link
                      href={transactionsHref}
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[#0BC18D] hover:underline"
                    >
                      Review
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Nothing was imported.</p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
