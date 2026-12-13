"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { formatCurrency } from "@/lib/format";
import { useAppHref } from "@/lib/app-base-path";
import { FINTRK_SHOW_WARNINGS, FINTRK_TRANSACTIONS_CHANGED } from "@/lib/notify-transactions-changed";

const SEEN_KEY = "fintrk-warning-notice";
const MAX_SEEN = 800;
const QUIET_MS = 8000;
const HOLD_MS = 8000;

type Warned = {
  id: string;
  postedDate: string;
  merchantName: string | null;
  rawDescription: string;
  baseAmount: string;
  baseCurrency: string;
};

type Notice = {
  key: number;
  rows: Warned[];
  total: number;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS[m - 1] ?? ""}`;
}

function labelOf(row: Warned): string {
  const name = row.merchantName?.trim();
  return name || row.rawDescription.trim().slice(0, 42) || "Transaction";
}

function readStore(): { primed: boolean; ids: string[] } {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    if (!raw) return { primed: false, ids: [] };
    const parsed = JSON.parse(raw) as { primed?: boolean; ids?: unknown };
    const ids = Array.isArray(parsed.ids) ? parsed.ids.filter((id): id is string => typeof id === "string") : [];
    return { primed: parsed.primed === true, ids };
  } catch {
    return { primed: false, ids: [] };
  }
}

function writeStore(primed: boolean, ids: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ primed, ids: [...ids].slice(-MAX_SEEN) }));
  } catch {
    /* storage can be unavailable */
  }
}

/**
 * A small card when a transaction arrives already flagged as a warning.
 * The first look only remembers what is already there. Flagging a row yourself stays quiet.
 */
export function WarningNotice() {
  const reduce = useReducedMotion();
  const router = useRouter();
  const href = useAppHref("/transactions?warnings=1");
  const [notice, setNotice] = useState<Notice | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const quietUntilRef = useRef(0);
  const reqRef = useRef(0);
  const keyRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const holdRef = useRef<number | null>(null);

  const dismiss = useCallback(() => setNotice(null), []);

  const openList = useCallback(() => {
    setNotice(null);
    window.dispatchEvent(new Event(FINTRK_SHOW_WARNINGS));
    router.push(href);
  }, [href, router]);

  const check = useCallback(async () => {
    const req = ++reqRef.current;
    let rows: Warned[] = [];
    try {
      const res = await fetch("/api/transactions?warningOnly=true&limit=100&sortBy=posted_date&sortDir=desc", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as { data?: Warned[] };
      rows = Array.isArray(json.data) ? json.data : [];
    } catch {
      return;
    }
    if (req !== reqRef.current) return;

    const seen = seenRef.current;
    const fresh = rows.filter((row) => row.id && !seen.has(row.id));
    for (const row of rows) if (row.id) seen.add(row.id);
    const quiet = !primedRef.current || Date.now() < quietUntilRef.current;
    primedRef.current = true;
    writeStore(true, seen);
    if (quiet || fresh.length === 0) return;

    fresh.sort((a, b) => (a.postedDate < b.postedDate ? 1 : a.postedDate > b.postedDate ? -1 : 0));
    keyRef.current += 1;
    setNotice({ key: keyRef.current, rows: fresh.slice(0, 3), total: fresh.length });
    if (holdRef.current) window.clearTimeout(holdRef.current);
    holdRef.current = window.setTimeout(() => setNotice(null), HOLD_MS);
  }, []);

  const schedule = useCallback(
    (quiet: boolean) => {
      if (quiet) quietUntilRef.current = Date.now() + QUIET_MS;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void check();
      }, 400);
    },
    [check],
  );

  useEffect(() => {
    const stored = readStore();
    seenRef.current = new Set(stored.ids);
    primedRef.current = stored.primed;
    schedule(false);
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ quietWarnings?: boolean }>).detail;
      schedule(detail?.quietWarnings === true);
    };
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => {
      window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (holdRef.current) window.clearTimeout(holdRef.current);
    };
  }, [schedule]);

  const rows = notice?.rows ?? [];
  const lead = rows[0];
  const total = notice?.total ?? rows.length;
  const many = total > 1;

  return (
    <div className="pointer-events-none fixed bottom-5 left-4 z-[206] w-[min(calc(100%-2rem),320px)] sm:bottom-6">
      <AnimatePresence>
        {notice && lead ? (
          <motion.div
            key={notice.key}
            role="status"
            aria-live="polite"
            initial={reduce ? { opacity: 0 } : { opacity: 0, x: -12, y: 8 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, x: -8, transition: { duration: 0.18 } }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-auto overflow-hidden rounded-2xl border border-[#ECAA0B]/35 bg-card/95 shadow-[0_16px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl"
          >
            <div className="flex items-stretch">
              <button type="button" onClick={openList} className="flex min-w-0 flex-1 items-start gap-3 px-3.5 py-3 text-left">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#ECAA0B]/15 text-[#ECAA0B] shadow-[0_0_16px_rgba(236,170,11,0.35)]">
                  <AlertTriangle className="h-4 w-4 drop-shadow-[0_0_6px_rgba(236,170,11,0.9)]" fill="currentColor" fillOpacity={0.22} strokeWidth={2.4} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-[#ECAA0B]">Warning</span>
                  <span className="mt-0.5 block truncate text-[13px] font-semibold leading-tight text-foreground">
                    {many ? `${total} new charges` : labelOf(lead)}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                    {many
                      ? rows.map(labelOf).join(", ")
                      : `${shortDate(lead.postedDate)} · ${formatCurrency(lead.baseAmount, lead.baseCurrency || "USD")}`}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss warning"
                className="px-2.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
