export type Entry = {
  id: string;
  date: string;
  amount: number;
  merchant: string;
  category: string;
  subcategory: string;
  recurring: boolean;
  country: string | null;
  accountId: string;
  labels: string[];
  fxFee: number | null;
  note: string | null;
};

export type Finding = {
  id: string;
  kind: "detective" | "leak" | "drift" | "event" | "priority" | "pace";
  title: string;
  detail: string;
  action: string;
  amount: number;
  category: string | null;
  month: string;
  ids: string[];
  series: number[];
};

export type Priority = { category: string; month: string; baseline: number; target: number; currency: string };
export type Evidence = Pick<Entry, "id" | "date" | "merchant" | "category" | "amount">;
export type Edition = {
  created: number;
  month: string;
  currency: string;
  spend: number;
  income: number | null;
  history: {
    month: string;
    spend: number | null;
    largest?: { name: string; amount: number };
    highlights: { category: string; text: string }[];
  }[];
  categories: { name: string; amount: number }[];
  findings: Finding[];
  leads: string[];
  questions: Record<string, string>;
};
export type EditionResponse = {
  edition: Edition | null;
  priority: Priority | null;
  expires: number;
};
