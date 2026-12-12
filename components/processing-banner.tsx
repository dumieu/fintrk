"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Loader2, CheckCircle2, AlertCircle, X, ArrowRight } from "lucide-react";
import { useAppHref } from "@/lib/app-base-path";
import { AutomationPrompt } from "@/components/automation-prompt";
import { dismissBatch, startIngestEngine, useIngest, type StatementState } from "@/lib/ingest/client-store";
import { describeStage, isIngestSummary } from "@/lib/ingest/summary";

/** A finished run with nothing wrong clears itself. */
const AUTO_DISMISS_MS = 20_000;

const isDone = (row: StatementState) => row.status === "completed" || row.status === "failed";

/**
 * Lives in the dashboard layout, so it is on every page. Keeps the import
 * queue moving wherever the user is, shows one compact progress card for the
 * whole run, and hosts the automation offers.
 */
export function ProcessingBanner() {
  const ingest = useIngest();
  const pathname = usePathname() ?? "";
  const uploadHref = useAppHref("/upload");
  const transactionsHref = useAppHref("/transactions");
  // The upload page shows every file itself.
  const onUploadPage = pathname.endsWith("/upload");

  useEffect(() => startIngestEngine(), []);

  const batch = ingest.batch;
  const done = batch.filter(isDone);
  const running = batch.length - done.length;
  const failed = done.filter((row) => row.status === "failed").length;
  const added = done.reduce(
    (sum, row) => sum + (isIngestSummary(row.summary) ? row.summary.added : row.status === "completed" ? (row.transactionsImported ?? 0) : 0),
    0,
  );
  const finishedRun = batch.length > 0 && running === 0;
  const current = batch.find((row) => row.status === "processing") ?? batch.find((row) => !isDone(row));

  useEffect(() => {
    if (!finishedRun) return;
    if (onUploadPage) {
      dismissBatch();
      return;
    }
    if (failed > 0) return;
    const timer = setTimeout(dismissBatch, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [finishedRun, onUploadPage, failed]);

  const showCard = batch.length > 0 && !onUploadPage;

  return (
    <div className="pointer-events-none fixed bottom-20 right-4 z-[204] flex w-[calc(100%-2rem)] max-w-sm flex-col items-stretch gap-2">
      <AutomationPrompt />
      <AnimatePresence>
        {showCard && (
          <motion.div
            key="import-run"
            role="status"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className={`pointer-events-auto rounded-xl border bg-chart-surface/98 p-3 shadow-lg backdrop-blur-md ${
              running > 0
                ? "border-[#AD74FF]/30 shadow-[#AD74FF]/10"
                : failed > 0
                  ? "border-[#FF6F69]/30 shadow-[#FF6F69]/10"
                  : "border-[#0BC18D]/30 shadow-[#0BC18D]/10"
            }`}
          >
            <div className="flex items-center gap-3">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  running > 0 ? "bg-[#AD74FF]/10" : failed > 0 ? "bg-[#FF6F69]/10" : "bg-[#0BC18D]/10"
                }`}
              >
                {running > 0 ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#AD74FF]" />
                ) : failed > 0 ? (
                  <AlertCircle className="h-4 w-4 text-[#FF6F69]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[#0BC18D]" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                {running > 0 ? (
                  <>
                    <p className="text-xs font-semibold text-foreground">
                      Importing {done.length + 1} of {batch.length}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {current ? `${describeStage(current.status, current.stage, current.attempts)} · ${current.fileName}` : "Waiting"}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-semibold text-foreground">
                      {added > 0
                        ? `${added.toLocaleString("en-US")} new ${added === 1 ? "transaction" : "transactions"}`
                        : failed === batch.length
                          ? "Import failed"
                          : "Nothing new"}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {batch.length} {batch.length === 1 ? "statement" : "statements"}
                      {failed > 0 && <span className="text-[#FF6F69]"> · {failed} failed</span>}
                    </p>
                  </>
                )}
              </div>

              {running > 0 ? (
                <Link
                  href={uploadHref}
                  className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-[#AD74FF] transition-colors hover:bg-[#AD74FF]/10"
                >
                  Details
                </Link>
              ) : (
                <div className="flex shrink-0 items-center gap-0.5">
                  {(failed > 0 || added > 0) && (
                    <Link
                      href={failed > 0 ? uploadHref : transactionsHref}
                      onClick={dismissBatch}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-[#0BC18D] transition-colors hover:bg-[#0BC18D]/10"
                    >
                      {failed > 0 ? "Details" : "Review"}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={dismissBatch}
                    aria-label="Dismiss"
                    className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {running > 0 && (
              <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-chart-border/40">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#AD74FF] to-[#2CA2FF] transition-[width] duration-500"
                  style={{ width: `${Math.max(4, Math.round((done.length / batch.length) * 100))}%` }}
                />
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
