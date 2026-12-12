"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  RotateCw,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { openStatementViewer } from "@/lib/open-statement-viewer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  dispatchTransactionsChanged,
  FINTRK_TRANSACTIONS_CHANGED,
} from "@/lib/notify-transactions-changed";
import { rescanStatement, useIngest } from "@/lib/ingest/client-store";
import { describeImport, describeStage } from "@/lib/ingest/summary";

type UploadedStatement = {
  id: number;
  status?: "completed" | "failed";
  summary?: unknown;
  error?: string | null;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  storedSize: number | null;
  hasFile: boolean;
  account: {
    name: string;
    institutionName: string | null;
    type: string;
    lastFour?: string | null;
  } | null;
  transactionStart: string | null;
  transactionEnd: string | null;
  transactionsImported: number;
  transactionsDuplicate: number;
  processedAt: string;
};

function formatRangeDate(value: string | null): string {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return "—";
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayPart = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    timeZone: "UTC",
  }).format(date);
  const monthPart = new Intl.DateTimeFormat("en-GB", {
    month: "short",
    timeZone: "UTC",
  }).format(date);
  const yearPart = new Intl.DateTimeFormat("en-GB", {
    year: "2-digit",
    timeZone: "UTC",
  }).format(date);
  return `${dayPart}-${monthPart}-${yearPart}`;
}

function accountLabel(statement: UploadedStatement): string {
  if (!statement.account) return statement.status === "failed" ? "" : "Account unavailable";
  const { name, lastFour } = statement.account;
  const institution = statement.account.institutionName?.trim();
  // New accounts are named after the bank: say it once, and say which card.
  const base = institution && institution.toLowerCase() !== name.trim().toLowerCase() ? `${institution} · ${name}` : name;
  return lastFour && !base.includes(lastFour) ? `${base} ••${lastFour}` : base;
}

/** Failed first (they need a decision), then newest statement period; ties by start date, upload time, id. */
function sortStatementsNewestFirst(list: UploadedStatement[]): UploadedStatement[] {
  return [...list].sort((a, b) => {
    const failedCmp = Number(b.status === "failed") - Number(a.status === "failed");
    if (failedCmp !== 0) return failedCmp;
    const endCmp = (b.transactionEnd ?? "").localeCompare(a.transactionEnd ?? "");
    if (endCmp !== 0) return endCmp;
    const startCmp = (b.transactionStart ?? "").localeCompare(a.transactionStart ?? "");
    if (startCmp !== 0) return startCmp;
    const processedCmp = b.processedAt.localeCompare(a.processedAt);
    if (processedCmp !== 0) return processedCmp;
    return b.id - a.id;
  });
}

export function UploadedStatementsList() {
  /** Statements sent back to the queue from this list. */
  const inQueue = useRef(new Set<number>());
  const [items, setItems] = useState<UploadedStatement[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<UploadedStatement | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [rescanError, setRescanError] = useState<{ id: number; message: string } | null>(null);
  const [rescanningId, setRescanningId] = useState<number | null>(null);
  const ingest = useIngest();

  const load = useCallback(async (mode: "initial" | "refresh" = "refresh") => {
    if (mode === "initial") setLoading(true);
    else setRefreshing(true);
    try {
      const res = await fetch("/api/statements", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { statements?: UploadedStatement[] };
      const listed = data.statements ?? [];
      // A statement being read again is not in the finished list: keep its row in place.
      setItems((current) => {
        const ids = new Set(listed.map((s) => s.id));
        return sortStatementsNewestFirst([...listed, ...current.filter((s) => !ids.has(s.id) && inQueue.current.has(s.id))]);
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  // Refresh whenever an import finishes or fails, here or from another page.
  const finishedTick = ingest.finishedTick;
  useEffect(() => {
    if (finishedTick > 0) void load("refresh");
  }, [finishedTick, load]);

  const rescan = useCallback(async (statement: UploadedStatement) => {
    setRescanError(null);
    setRescanningId(statement.id);
    inQueue.current.add(statement.id);
    const result = await rescanStatement(statement.id);
    setRescanningId(null);
    if (!result.ok) {
      inQueue.current.delete(statement.id);
      setRescanError({ id: statement.id, message: result.error });
    }
  }, []);

  useEffect(() => {
    const onChanged = () => void load("refresh");
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
  }, [load]);

  const closeDeleteDialog = useCallback(() => {
    if (deletingId !== null) return;
    setPendingDelete(null);
    setDeleteError(null);
  }, [deletingId]);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || deletingId !== null) return;
    setDeletingId(pendingDelete.id);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/statements/${pendingDelete.id}`, { method: "DELETE" });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setDeleteError(body.error ?? "Could not delete this statement");
        return;
      }
      inQueue.current.delete(pendingDelete.id);
      setItems((prev) => prev.filter((item) => item.id !== pendingDelete.id));
      setPendingDelete(null);
      dispatchTransactionsChanged();
    } catch {
      setDeleteError("Network error. Please try again.");
    } finally {
      setDeletingId(null);
    }
  }, [pendingDelete, deletingId]);

  return (
    <>
      <motion.section
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.18 }}
        className="mt-6 overflow-hidden rounded-2xl border border-chart-border bg-chart-muted/50"
      >
        <div className="flex items-center justify-between gap-3 border-b border-chart-border px-5 py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <FileText className="h-4 w-4 text-[#0BC18D]" />
              Statements
            </h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Originals are kept encrypted. View one, re-scan it for anything missing, or delete it with its transactions.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void load("refresh")}
            disabled={refreshing || loading}
            className="text-muted-foreground hover:text-foreground"
          >
            {refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 px-5 py-8 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-[#AD74FF]" />
            Loading statements
          </div>
        ) : items.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.05]">
              <CalendarDays className="h-4 w-4 text-muted-foreground" />
            </div>
            <p className="mt-3 text-sm font-medium text-foreground">No statements yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Drop one above. It shows up here once it is imported.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            <AnimatePresence initial={false}>
              {items.map((statement) => {
                const live = ingest.rows.get(statement.id);
                const working = live?.status === "uploaded" || live?.status === "processing";
                const failed = !working && (live ? live.status === "failed" : statement.status === "failed");
                const said = describeImport(live && !working ? live.summary : statement.summary, {
                  imported: statement.transactionsImported,
                  duplicate: statement.transactionsDuplicate,
                });
                const problem =
                  rescanError?.id === statement.id
                    ? rescanError.message
                    : failed
                      ? ((live?.status === "failed" ? live.aiError : null) ?? statement.error ?? "Could not be imported.")
                      : null;
                return (
                <motion.div
                  key={statement.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
                  className="grid gap-3 px-5 py-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto] sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {working ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#AD74FF]" />
                      ) : failed ? (
                        <AlertCircle className="h-4 w-4 shrink-0 text-[#FF6F69]" />
                      ) : said.attention ? (
                        <AlertTriangle className="h-4 w-4 shrink-0 text-[#ECAA0B]" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0BC18D]" />
                      )}
                      <p className="truncate text-xs font-semibold text-foreground">{statement.name}</p>
                    </div>
                    <p className="mt-0.5 pl-6 text-[10px] leading-snug text-muted-foreground">
                      {working && live ? (
                        <span className="text-[#AD74FF]">{describeStage(live.status, live.stage, live.attempts)}</span>
                      ) : problem ? (
                        <span className="text-[#FF6F69]">{problem}</span>
                      ) : (
                        [
                          `${statement.transactionsImported.toLocaleString("en-US")} ${statement.transactionsImported === 1 ? "transaction" : "transactions"}`,
                          ...(said.attention ? said.details.slice(-2) : []),
                        ].join(" · ")
                      )}
                    </p>
                  </div>
                  <p className="min-w-0 truncate text-xs text-muted-foreground sm:text-right">
                    {accountLabel(statement)}
                  </p>
                  {statement.transactionStart || statement.transactionEnd ? (
                    <p className="rounded-full border border-chart-border bg-chart-muted px-2.5 py-1 text-right text-[11px] font-medium tabular-nums text-foreground">
                      {formatRangeDate(statement.transactionStart)} : {formatRangeDate(statement.transactionEnd)}
                    </p>
                  ) : (
                    <span />
                  )}
                  <div className="flex justify-end gap-1 sm:justify-center">
                    {statement.hasFile && (
                      <button
                        type="button"
                        onClick={() => void rescan(statement)}
                        disabled={working || rescanningId === statement.id}
                        className="grid h-7 w-7 place-items-center rounded-md text-[#2CA2FF] transition-colors hover:bg-[#2CA2FF]/10 disabled:opacity-40"
                        aria-label={`${failed ? "Retry" : "Re-scan"} ${statement.name}`}
                        title={failed ? "Retry" : "Re-scan: add anything missing"}
                      >
                        <RotateCw className={`h-3.5 w-3.5 ${rescanningId === statement.id ? "animate-spin" : ""}`} />
                      </button>
                    )}
                    {statement.hasFile && (
                      <button
                        type="button"
                        onClick={() =>
                          openStatementViewer({
                            statementId: statement.id,
                            fileName: statement.name,
                            mimeType: statement.mimeType,
                          })
                        }
                        className="grid h-7 w-7 place-items-center rounded-md text-[#0BC18D] transition-colors hover:bg-[#0BC18D]/10"
                        aria-label={`View ${statement.name}`}
                        title="View statement"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setPendingDelete(statement);
                      }}
                      disabled={deletingId === statement.id}
                      className="grid h-7 w-7 place-items-center rounded-md text-[#FF6F69] transition-colors hover:bg-[#FF6F69]/10 disabled:opacity-40"
                      aria-label={`Delete ${statement.name}`}
                      title="Delete statement"
                    >
                      {deletingId === statement.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </motion.section>

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => !open && closeDeleteDialog()}>
        <DialogContent className="border-chart-border bg-card text-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white">Delete uploaded statement?</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {pendingDelete ? (
                <>
                  This permanently removes{" "}
                  <span className="font-medium text-foreground">{pendingDelete.name}</span>, all{" "}
                  {pendingDelete.transactionsImported.toLocaleString("en-US")} related transactions,
                  and its upload history. You can drop the same file again later.
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p className="text-xs text-[#FF6F69]">{deleteError}</p>
          ) : null}
          <DialogFooter className="border-chart-border bg-transparent">
            <Button
              type="button"
              variant="ghost"
              onClick={closeDeleteDialog}
              disabled={deletingId !== null}
              className="text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void confirmDelete()}
              disabled={deletingId !== null}
              className="bg-[#FF6F69] text-white hover:bg-[#FF6F69]/90"
            >
              {deletingId !== null ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Deleting…
                </>
              ) : (
                "Delete permanently"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
