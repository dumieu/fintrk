/** Grouping and sizing for the transactions table. Pure, so it can be tested. */

export type GroupMode = "day" | "month" | "category" | "merchant" | "none";

/** How rows are split. "subcategory" is used inside one open category. */
export type GroupSplit = GroupMode | "subcategory";

/** Key a top-level category is matched on, shared by rows and by server totals. */
export function categoryKey(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase() || "~uncategorized";
}

export interface GroupableTxn {
  id: string;
  postedDate: string;
  baseAmount: string;
  categoryName: string | null;
  subcategoryName: string | null;
  merchantName: string | null;
  rawDescription: string;
}

export interface GroupPart {
  category: string | null;
  subcategory: string | null;
  value: number;
}

export interface TxnGroup<T> {
  /** Unique within the list, stable while rows load. */
  key: string;
  title: string;
  /** Short context next to the title, for example "Today". */
  hint: string | null;
  /** Top-level category of a category group, else null. */
  categoryName: string | null;
  rows: T[];
  /** Money out (positive number) and money in for the rows loaded so far. */
  out: number;
  in: number;
  /** Money out split by category (or by subcategory inside a category group), largest first. */
  parts: GroupPart[];
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function displayName(txn: GroupableTxn): string {
  return (txn.merchantName ?? "").trim() || txn.rawDescription.trim() || "Unknown";
}

function keyFor(mode: GroupSplit, txn: GroupableTxn): string {
  switch (mode) {
    case "day":
      return txn.postedDate.slice(0, 10);
    case "month":
      return txn.postedDate.slice(0, 7);
    case "category":
      return categoryKey(txn.categoryName);
    case "subcategory":
      return `${categoryKey(txn.categoryName)}\u0000${(txn.subcategoryName ?? "").trim().toLowerCase()}`;
    case "merchant":
      return displayName(txn).toLowerCase();
    case "none":
      return "all";
  }
}

function titleFor(mode: GroupSplit, txn: GroupableTxn, today: Date): { title: string; hint: string | null } {
  if (mode === "day") {
    const iso = txn.postedDate.slice(0, 10);
    const [y, m, d] = iso.split("-").map(Number);
    const date = new Date(y, (m || 1) - 1, d || 1);
    const title = `${WEEKDAYS[date.getDay()]} ${d} ${MONTHS[date.getMonth()]} ${y}`;
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const hint = iso === dayKey(today) ? "Today" : iso === dayKey(yesterday) ? "Yesterday" : null;
    return { title, hint };
  }
  if (mode === "month") {
    const [y, m] = txn.postedDate.slice(0, 7).split("-").map(Number);
    const isThisMonth = y === today.getFullYear() && m === today.getMonth() + 1;
    return { title: `${MONTHS_LONG[(m || 1) - 1]} ${y}`, hint: isThisMonth ? "This month" : null };
  }
  if (mode === "category") return { title: txn.categoryName?.trim() || "Uncategorized", hint: null };
  if (mode === "subcategory") {
    return { title: txn.subcategoryName?.trim() || txn.categoryName?.trim() || "Uncategorized", hint: null };
  }
  if (mode === "merchant") return { title: displayName(txn), hint: null };
  return { title: "All transactions", hint: null };
}

/**
 * Split rows into groups, keeping the order they arrive in. A new group starts
 * whenever the key changes, so the server sort decides the group order.
 */
export function buildGroups<T extends GroupableTxn>(rows: T[], mode: GroupSplit, today: Date = new Date()): TxnGroup<T>[] {
  const groups: TxnGroup<T>[] = [];
  const seen = new Map<string, number>();
  const partMaps: Map<string, GroupPart>[] = [];
  let current: TxnGroup<T> | null = null;
  let currentKey: string | null = null;
  let currentParts: Map<string, GroupPart> | null = null;

  for (const row of rows) {
    const key = keyFor(mode, row);
    if (!current || key !== currentKey) {
      const repeat = seen.get(key) ?? 0;
      seen.set(key, repeat + 1);
      const { title, hint } = titleFor(mode, row, today);
      current = {
        key: repeat === 0 ? key : `${key}#${repeat}`,
        title,
        hint,
        categoryName: mode === "category" || mode === "subcategory" ? (row.categoryName?.trim() || null) : null,
        rows: [],
        out: 0,
        in: 0,
        parts: [],
      };
      currentKey = key;
      currentParts = new Map();
      groups.push(current);
      partMaps.push(currentParts);
    }
    current.rows.push(row);
    const amount = Number.parseFloat(row.baseAmount);
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (amount > 0) {
      current.in += amount;
      continue;
    }
    current.out += -amount;
    const category = row.categoryName?.trim() || null;
    const subcategory =
      mode === "category" || mode === "subcategory" ? (row.subcategoryName?.trim() || null) : null;
    const partKey = `${category ?? ""}\u0000${subcategory ?? ""}`;
    const part = currentParts!.get(partKey);
    if (part) part.value += -amount;
    else currentParts!.set(partKey, { category, subcategory, value: -amount });
  }

  groups.forEach((group, i) => {
    group.parts = Array.from(partMaps[i].values()).sort((a, b) => b.value - a.value);
    group.out = Math.round(group.out * 100) / 100;
    group.in = Math.round(group.in * 100) / 100;
  });
  return groups;
}

/**
 * Amount that fills a row's size bar: the 95th percentile of the loaded rows,
 * so one unusually large payment does not flatten every other bar.
 */
export function amountScaleFor(rows: readonly { baseAmount: string }[]): number {
  const values: number[] = [];
  for (const row of rows) {
    const amount = Math.abs(Number.parseFloat(row.baseAmount));
    if (Number.isFinite(amount) && amount > 0) values.push(amount);
  }
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  return values[Math.min(values.length - 1, Math.floor(values.length * 0.95))];
}

/** Rows between two ids, inclusive, in list order. Empty when either id is missing. */
export function rangeBetween(orderedIds: readonly string[], fromId: string, toId: string): string[] {
  const a = orderedIds.indexOf(fromId);
  const b = orderedIds.indexOf(toId);
  if (a < 0 || b < 0) return [];
  return orderedIds.slice(Math.min(a, b), Math.max(a, b) + 1);
}
