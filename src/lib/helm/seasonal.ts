// Seasonal rates, read safely (3 Dec 2026). The extractor is an AI: it is asked
// for {label, fee, snippet}, but it once saved the amount as
// {label, snippet, charter_fee: {value, ...}} (SEAS THE DAY). The review card
// formatted `fee` without looking and took the whole request page down. Every
// reader AND the extractor now go through here, so a rate is either a real
// positive number or plainly "on request" - never undefined. No arithmetic:
// a single figure is read, figures are never combined.

/** `period` = the dates of the season in the supplier's words, when given. */
export type SeasonalRate = { label: string; fee: number; snippet: string; period?: string };
export type ReadRate = Omit<SeasonalRate, "fee"> & { fee: number | null };

// Where the amount has been seen, or could plausibly land. `fee` always wins.
const FEE_KEYS = ["fee", "charter_fee", "weekly", "weekly_rate", "weekly_fee", "rate", "price", "amount", "value"] as const;

const AMOUNT_RE = /\d{1,3}(?:[.,\s]\d{3})+(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d{1,2}(?!\d))?/g;

/** One amount out of a number, a string ("EUR 39,000/week", "28.000") or a
 *  {value} field. null when there is none, or when two different amounts are
 *  written and picking one would be a guess. */
export function readAmount(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v === "string") {
    const found = new Set<number>();
    for (const raw of v.replace(/ | /g, " ").match(AMOUNT_RE) ?? []) {
      const dec = raw.match(/[.,](\d{1,2})$/);
      const whole = (dec ? raw.slice(0, -dec[0].length) : raw).replace(/[.,\s]/g, "");
      const n = Number(dec ? `${whole}.${dec[1]}` : whole);
      // Below 100 it is a count, a day or a percentage, not a charter rate.
      if (Number.isFinite(n) && n >= 100) found.add(n);
    }
    return found.size === 1 ? [...found][0] : null;
  }
  if (typeof v === "object" && !Array.isArray(v) && "value" in v) return readAmount((v as { value: unknown }).value);
  return null;
}

/** Every entry, with fee = null where no amount can be read. For display. */
export function readSeasonalRates(rates: unknown): ReadRate[] {
  if (!Array.isArray(rates)) return [];
  return rates
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r))
    .map((r) => {
      let fee: number | null = null;
      for (const k of FEE_KEYS) { fee = readAmount(r[k]); if (fee !== null) break; }
      const str = (x: unknown) => (typeof x === "string" || typeof x === "number" ? String(x).trim() : "");
      const period = str(r.period);
      return { label: str(r.label) || str(r.season) || "Rate", fee, snippet: str(r.snippet), ...(period ? { period } : {}) };
    });
}

/** Only the entries with a real number. For saving and for arithmetic. */
export function pricedSeasonalRates(rates: unknown): SeasonalRate[] {
  return readSeasonalRates(rates).filter((r): r is SeasonalRate => r.fee !== null);
}

/** "€ 39,000", or "on request" when there is no number to show. */
export function feeLabel(fee: number | null | undefined): string {
  return typeof fee === "number" && Number.isFinite(fee) ? `€ ${fee.toLocaleString("en-US")}` : "on request";
}
