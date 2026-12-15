import { MAX_PROJECTION_AGE, type NetWorthSettings } from "../net-worth";
import { formatCurrencyInteger } from "../format";

type ScenarioKey = "retirementAge" | "monthlyContribution" | "annualDrawdown" | "inflationRate" | "defaultGrowthRate";
type ScenarioPatch = Partial<Pick<NetWorthSettings, ScenarioKey>>;
type Result = { patch: ScenarioPatch } | { error: string };
type Clause = { key: ScenarioKey; value: number } | { error: string };

const years = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const cashFlow = /^(save|invest|spend) (?:(?:an? )?(extra|additional) )?([$€£¥])?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,3})?(k)?(?: (more|less|extra))?\s*(monthly|annually|yearly|(?:a|per|each|every) (?:month|year)|\/(?:mo|month|yr|year))(?: (more|less|extra))?$/;

function parseClause(text: string, plan: NetWorthSettings): Clause {
  const absolute = text.match(/^(?:retire (?:at |by )?(?:age )?|retirement age (?:to )?)(\d{1,3})$/);
  const relative = text.match(/^retire (\d{1,3}|[a-z]+) (?:years?|yrs?) (early|earlier|sooner|later)$/);
  if (absolute || relative) {
    let age = plan.retirementAge;
    if (relative) {
      const count = relative[1] === "a" ? 1 : Number(relative[1]) || years.indexOf(relative[1]);
      if (count < 1) return { error: "Use a whole number of years, like “retire 3 years earlier”." };
      age += relative[2] === "later" ? count : -count;
    } else if (absolute) {
      age = Number(absolute[1]);
    }
    const min = Math.max(30, plan.currentAge);
    if (age < min || age > MAX_PROJECTION_AGE) {
      return { error: `Choose a retirement age from ${min} to ${MAX_PROJECTION_AGE}.` };
    }
    return { key: "retirementAge", value: age };
  }

  const flow = text.replace(/ (?:in|during|after) retirement$/, "");
  const money = flow.match(cashFlow);
  if (money && (flow === text || money[1] === "spend")) {
    const [, verb, extra, symbol, amount, fraction, k, before, period, after] = money;
    if (symbol && !formatCurrencyInteger(0, plan.currency).includes(symbol)) {
      return { error: `Use ${plan.currency} amounts without a currency symbol. No currency conversion is applied.` };
    }
    if ([extra, before, after].filter(Boolean).length > 1) {
      return { error: "Use just one direction per amount, like “save 500 more monthly”." };
    }
    const spending = verb === "spend";
    const key = spending ? "annualDrawdown" : "monthlyContribution";
    const monthly = period.includes("mo");
    const units = Number(amount.replaceAll(",", "") + (fraction ?? "")) * (k ? 1000 : 1);
    const value = spending ? (monthly ? units * 12 : units) : (monthly ? units : units / 12);
    const direction = extra ?? before ?? after;
    const next = direction ? plan[key] + (direction === "less" ? -value : value) : value;
    const max = spending ? 100_000_000 : 1_000_000;
    if (!Number.isFinite(next) || next < 0 || next > max || Math.abs(next - Math.round(next)) > 1e-7) {
      return { error: `${spending ? "Yearly retirement spending" : "Monthly savings"} must be a whole amount from 0 to ${max.toLocaleString("en-US")}.` };
    }
    return { key, value: Math.round(next) };
  }

  const rate = text.replace(/^(\d{1,3}%) (inflation|growth|returns?)$/, "$2 $1")
    .match(/^(?:set |assume )?(inflation|(?:default )?growth|returns?)(?: rate)? (?:at |to |is |of |rises? to |falls? to )?(\d{1,3})%$/);
  if (rate) {
    const inflation = rate[1] === "inflation";
    const max = inflation ? 10 : 20;
    if (Number(rate[2]) > max) return { error: `Choose ${inflation ? "inflation" : "growth"} from 0% to ${max}%.` };
    return { key: inflation ? "inflationRate" : "defaultGrowthRate", value: Number(rate[2]) / 100 };
  }

  return { error: `I couldn't match “${text}”. Try a retirement age, monthly savings, retirement spending, growth or inflation.` };
}

/** Interpret the entire request against the unchanged plan, or reject it as a unit. */
export function parseScenario(input: string, plan: NetWorthSettings): Result {
  if (plan.currentAge >= MAX_PROJECTION_AGE) return { error: `The projection ends at age ${MAX_PROJECTION_AGE}.` };
  const text = input.trim().toLowerCase().replace(/\s+/g, " ").replace(/^what if /, "").replace(/[?!.]$/, "");
  if (!text || input.length > 240) return { error: "Enter a scenario of up to 240 characters." };
  const patch: ScenarioPatch = {};
  let changed = false;
  for (const clause of text.split(/,? (?:and|&|plus) |, |;\s*/)) {
    const result = parseClause(clause.trim().replace(/^i /, ""), plan);
    if ("error" in result) return result;
    if (result.key in patch) return { error: "Give each lever just one value. Nothing was changed." };
    patch[result.key] = result.value;
    changed ||= plan[result.key] !== result.value;
  }
  return changed ? { patch } : { error: "That already matches your plan. Try another value." };
}
