// src/lib/helm/review.ts
// 2026-12-29: the review of a proposal, as the panels in the browser work it
// out (dashboard/helm/[id]/CombinedPanel.tsx, GeneratePanel.tsx and
// TermsEditor.tsx), in plain functions: what the cards show when they open,
// when a yacht is ready, and what Generate is sent. George's own app asks for
// these through api/hooks/app-helm-proposal.
//
// The panels keep their own copies. When one of them changes, change it here
// too. No money is worked out here: that is lib/helm/pricing, for everyone.

import { cabinPairs } from "@/lib/helm/edition-facts";
import { allInNumber, type PricingInput, type PricingMode } from "@/lib/helm/pricing";
import { readSeasonalRates } from "@/lib/helm/seasonal";

export type Confidence = "high" | "medium" | "low";
export type Field = { value?: unknown; confidence?: Confidence; snippet?: string } | null | undefined;
export type Flag = { code: string; message: string };
type AnyRec = Record<string, unknown>;

/** One yacht as the extractor saved it. */
export type Card = {
  vessel_name?: Field; vessel_type?: Field; spec_line?: Field; embarkation?: Field; disembarkation?: Field;
  dates?: { from?: Field; to?: Field };
  pricing?: Record<string, Field>;
  extras?: { payable_at_base?: { label?: string; amount?: string }[]; security_deposit?: string; free_onboard?: string[] };
  seasonal_rates?: unknown;
  content?: AnyRec;
  dossier_key?: string;
  suggested_mode?: PricingMode;
  flags?: Flag[];
  period_options?: { label?: string; dates?: string; fee?: number; fee_disp?: string; apa_pct?: number; vat_pct?: number; note?: string }[];
};

export type Extras = { payable_at_base: { label: string; amount: string }[]; security_deposit: string; free_onboard: string };
export type Period = { label: string; dates: string; fee: string; apa: string; vat: string; note: string };
export type Vessel = { name: string; type: string; spec_line: string; embarkation: string; disembarkation: string; date_from: string; date_to: string };
/** One yacht as George left it: a row of review_draft.yachts. */
export type Row = {
  px: Record<string, string>;
  priceMode: PricingMode;
  resolved: string[];
  vessel: Vessel;
  extras?: Extras;
  periods?: Period[];
  excluded?: boolean;
  manual_note?: string;
  tier?: string;
};
/** The one yacht of a single proposal: review_draft itself. */
export type SingleRow = Pick<Row, "px" | "priceMode" | "resolved"> & { vessel: Vessel & { period_line: string; price_sub: string } };
export type Week = { title: string; days: { leg: string; note: string }[] };
export type TermsState = {
  included: string; not_included: string; obligatory_extras: string; free_onboard: string;
  security_deposit: string; payment: string; skipper: string; cancellation: string; notes: string;
};
export type CharterType = "weekly" | "bareboat" | "daily" | "custom";

export const PX_KEYS = [
  "charter_fee", "apa_pct", "apa_amount", "vat_pct", "vat_amount", "extras_text", "all_inclusive_total", "discount_pct",
  "relocation_fee", "all_in_override", "half_day_rate", "full_day_rate", "half_day_label", "full_day_label", "currency",
] as const;
export const TIERS = ["Our Recommendation", "The Considered Value", "The Balanced Choice", "The Statement", "The Considered Choice"];
export const WEEK_LIMITS = { title: 30, leg: 34, note: 110, days: 8, weeks: 2 } as const;
export const NOTE_MAX = 240;
export const COVER_LINE_MAX = 100;
export const CHARTER_TYPES: [CharterType, string][] = [["weekly", "Weekly"], ["bareboat", "Bareboat"], ["daily", "Daily"], ["custom", "Custom"]];
export const STOP_CODES = new Set(["MISSING_APA", "MULTIPLE_SEASONAL_RATES", "DIVIDE_BY_UNCLEAR", "NO_PRICE_FOUND", "AMBIGUOUS", "SPLIT_SEASON_CALCULATED"]);
export const EMPTY_EXTRAS: Extras = { payable_at_base: [], security_deposit: "", free_onboard: "" };
export const EMPTY_TERMS: TermsState = {
  included: "", not_included: "", obligatory_extras: "", free_onboard: "",
  security_deposit: "", payment: "", skipper: "", cancellation: "", notes: "",
};

const text = (v: unknown) => (v ?? "").toString();
const said = (f: Field) => (f?.value ? String(f.value) : "");

// ── What a card shows when it opens ────────────────────────────────────────

function pricesFrom(y?: Card | null): Record<string, string> {
  const o: Record<string, string> = Object.fromEntries(PX_KEYS.map((k) => [k, k === "currency" ? "EUR" : ""]));
  if (y) for (const k of PX_KEYS) {
    const v = y.pricing?.[k]?.value;
    if (v !== null && v !== undefined && v !== "") o[k] = String(v);
  }
  return o;
}

export function seedPx(y?: Card | null): Record<string, string> {
  const o = pricesFrom(y);
  const sr = readSeasonalRates(y?.seasonal_rates);
  if (sr.length >= 2) {
    o.half_day_label = sr[0].label;
    o.full_day_label = sr[1].label;
    if (sr[0].fee !== null) o.half_day_rate = String(sr[0].fee);
    if (sr[1].fee !== null) o.full_day_rate = String(sr[1].fee);
  }
  return o;
}

/** The same for a single proposal, which names its two day rates from the start. */
export function seedSinglePx(y?: Card | null): Record<string, string> {
  const o = pricesFrom(y);
  const sr = readSeasonalRates(y?.seasonal_rates);
  if (!o.half_day_label) o.half_day_label = "Half day (5h)";
  if (!o.full_day_label) o.full_day_label = "Full day (8h)";
  if (!o.half_day_rate && sr[0]?.fee) o.half_day_rate = String(sr[0].fee);
  if (!o.full_day_rate && sr[1]?.fee) o.full_day_rate = String(sr[1].fee);
  return o;
}

export function extrasFrom(x?: Card["extras"]): Extras {
  return {
    payable_at_base: (Array.isArray(x?.payable_at_base) ? x.payable_at_base : [])
      .map((p) => ({ label: text(p?.label), amount: text(p?.amount) }))
      .filter((p) => p.label.trim() || p.amount.trim()),
    security_deposit: text(x?.security_deposit),
    free_onboard: (Array.isArray(x?.free_onboard) ? x.free_onboard : []).map((s) => String(s ?? "")).join("\n"),
  };
}

export function periodsFrom(opts?: Card["period_options"]): Period[] {
  return (Array.isArray(opts) ? opts : []).map((p) => ({
    label: text(p?.label),
    dates: text(p?.dates),
    fee: p?.fee !== undefined && p?.fee !== null ? String(p.fee) : text(p?.fee_disp),
    apa: p?.apa_pct !== undefined && p?.apa_pct !== null ? String(p.apa_pct) : "",
    vat: p?.vat_pct !== undefined && p?.vat_pct !== null ? String(p.vat_pct) : "12",
    note: text(p?.note),
  }));
}

export function normPeriods(rows?: unknown): Period[] {
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const o = (r ?? {}) as Partial<Period>;
    return { label: text(o.label), dates: text(o.dates), fee: text(o.fee), apa: text(o.apa), vat: text(o.vat), note: text(o.note) };
  });
}

const vesselFrom = (y?: Card | null): Vessel => ({
  name: said(y?.vessel_name), type: said(y?.vessel_type), spec_line: said(y?.spec_line),
  embarkation: said(y?.embarkation), disembarkation: said(y?.disembarkation),
  date_from: said(y?.dates?.from), date_to: said(y?.dates?.to),
});

export const seedRow = (y: Card): Row => ({
  px: seedPx(y), priceMode: y.suggested_mode || "breakdown", resolved: [], vessel: vesselFrom(y),
  extras: extrasFrom(y.extras), periods: periodsFrom(y.period_options),
});

/** A saved row is restored as it was, but never trusted blindly. */
export function safeRow(row: unknown, seed: Row): Row {
  const r = (row && typeof row === "object" ? row : seed) as Row;
  const hasPx = !!r.px && typeof r.px === "object";
  const px: Record<string, string> = {};
  for (const k of Object.keys(seed.px)) px[k] = k === "currency" ? "EUR" : "";
  for (const [k, v] of Object.entries(hasPx ? r.px : seed.px)) if (v !== null && v !== undefined) px[k] = String(v);
  const vessel = { ...seed.vessel, ...(r.vessel ?? {}) };
  for (const k of Object.keys(vessel) as (keyof Vessel)[]) {
    vessel[k] = hasPx && r.vessel ? String(r.vessel[k] ?? "") : String(r.vessel?.[k] ?? seed.vessel[k]);
  }
  return {
    ...(hasPx ? r : { ...seed, ...r }), px, vessel,
    priceMode: r.priceMode || seed.priceMode,
    resolved: Array.isArray(r.resolved) ? r.resolved : [],
    ...(r.extras ? {
      extras: {
        payable_at_base: (Array.isArray(r.extras.payable_at_base) ? r.extras.payable_at_base : [])
          .map((p) => ({ label: String(p?.label ?? ""), amount: String(p?.amount ?? "") })),
        security_deposit: String(r.extras.security_deposit ?? ""),
        free_onboard: String(r.extras.free_onboard ?? ""),
      },
    } : {}),
  };
}

type Draft = AnyRec & { mode?: unknown; yachts?: unknown };
const nameKey = (x: unknown) => String(x ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** The rows of a combined review: George's where they still describe the same yacht. */
export function rowsOf(cards: Card[], draft: Draft | null): Row[] {
  const seeds = cards.map(seedRow);
  const saved = draft && draft.mode === "combined" && Array.isArray(draft.yachts) ? (draft.yachts as Row[]) : [];
  if (!saved.length) return seeds;
  if (saved.length === seeds.length) return saved.map((row, i) => safeRow(row, seeds[i]));
  return seeds.map((seed, i) => (saved[i] && nameKey(saved[i].vessel?.name) === nameKey(seed.vessel.name) ? safeRow(saved[i], seed) : seed));
}

/** After yachts were added at the end: his rows stay as they are, the new ones open fresh. */
export function rowsAfterAdd(cards: Card[], draft: Draft | null): Row[] {
  const seeds = cards.map(seedRow);
  const saved = draft && draft.mode === "combined" && Array.isArray(draft.yachts) ? draft.yachts : [];
  return seeds.map((seed, i) => (i < saved.length ? safeRow(saved[i], seed) : seed));
}

export function singleOf(card: Card | null, draft: Draft | null): SingleRow {
  const d = draft && draft.mode === "single" ? (draft as unknown as Partial<SingleRow>) : null;
  return {
    px: d?.px && typeof d.px === "object"
      ? Object.fromEntries(Object.entries(d.px).map(([k, v]) => [k, String(v ?? "")]))
      : seedSinglePx(card),
    priceMode: d?.priceMode ?? card?.suggested_mode ?? "breakdown",
    vessel: d?.vessel ?? { ...vesselFrom(card), period_line: "", price_sub: "" },
    resolved: Array.isArray(d?.resolved) ? d.resolved : [],
  };
}

// ── The last page ──────────────────────────────────────────────────────────

const TERM_LISTS = ["included", "not_included", "obligatory_extras", "free_onboard"] as const;
const TERM_LINES = ["security_deposit", "payment", "skipper", "cancellation", "notes"] as const;

export function termsStateFromObject(t: unknown): TermsState {
  const o = t && typeof t === "object" ? (t as AnyRec) : {};
  const out = { ...EMPTY_TERMS };
  for (const k of TERM_LISTS) { const v = o[k]; if (Array.isArray(v)) out[k] = v.map((x) => String(x ?? "")).join("\n"); }
  for (const k of TERM_LINES) { const v = o[k]; if (typeof v === "string") out[k] = v; }
  return out;
}

export function termsObjectFromState(s: TermsState): AnyRec | undefined {
  const out: AnyRec = {};
  for (const k of TERM_LISTS) { const v = s[k].split("\n").map((x) => x.trim()).filter(Boolean); if (v.length) out[k] = v; }
  for (const k of TERM_LINES) { const v = s[k].trim(); if (v) out[k] = v; }
  return Object.keys(out).length ? out : undefined;
}

export function suggestedTerms(ct: CharterType): TermsState {
  if (ct === "bareboat") {
    return {
      ...EMPTY_TERMS,
      included: "Use of the yacht and her equipment\nMarine insurance\nApplicable taxes & VAT",
      not_included: "Fuel\nPort fees\nFood & beverages",
      obligatory_extras: "End cleaning / transit log (paid locally per the operator)",
      security_deposit: "A refundable security deposit applies, returned after disembarkation less any damage",
      skipper: "Skipper licence required for bareboat; a professional skipper can be arranged on request",
      payment: "To be confirmed per yacht",
    };
  }
  if (ct === "daily") {
    return { ...EMPTY_TERMS, included: "The cruising hours and route for the day, with inclusions per the operator", payment: "To be confirmed" };
  }
  return { ...EMPTY_TERMS };
}

// ── Is it ready ────────────────────────────────────────────────────────────

/** A yacht's figures as pricing.ts takes them: the live preview and the PDF read the same. */
export function pricingOf(px: Record<string, string>, mode: PricingMode, kind: "combined" | "single" = "combined"): PricingInput {
  const num = (x: unknown) => {
    const t = String(x ?? "").trim();
    if (t === "") return null;
    const n = Number(t.replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  const relocation = px.relocation_fee || "";
  const day = mode === "day_charter";
  const labels = day || kind === "combined";
  return {
    mode,
    currency: px.currency || "EUR",
    charter_fee: num(px.charter_fee),
    apa_pct: num(px.apa_pct), apa_amount: num(px.apa_amount),
    vat_pct: num(px.vat_pct), vat_amount: num(px.vat_amount),
    extras_text: String(px.extras_text ?? "").trim() || null,
    all_inclusive_total: num(px.all_inclusive_total),
    discount_pct: num(px.discount_pct),
    relocation_fee: /[0-9]/.test(relocation) ? num(relocation) : null,
    relocation_note: relocation.trim() && !/[0-9]/.test(relocation) ? relocation.trim() : null,
    all_in_override: num(px.all_in_override),
    half_day_rate: day ? num(px.half_day_rate) : null,
    full_day_rate: day ? num(px.full_day_rate) : null,
    half_day_label: labels ? (px.half_day_label || "").trim() || null : null,
    full_day_label: labels ? (px.full_day_label || "").trim() || null : null,
  };
}

export function stopsOf(card: Card | null | undefined, mode: PricingMode): Flag[] {
  if (mode === "day_charter") return [];
  return (card?.flags || []).filter((f) => STOP_CODES.has(f.code) && !(mode === "all_inclusive" && (f.code === "MISSING_APA" || f.code === "MISSING_VAT")));
}
export const warnsOf = (card: Card | null | undefined): Flag[] => (card?.flags || []).filter((f) => !STOP_CODES.has(f.code));

type Priced = Pick<Row, "px" | "priceMode" | "resolved">;
export function hasFee(s: Priced): boolean {
  if (s.priceMode === "day_charter") return Number(s.px.half_day_rate) > 0 || Number(s.px.full_day_rate) > 0;
  return s.priceMode === "all_inclusive" ? Number(s.px.all_inclusive_total) > 0 : !!s.px.charter_fee?.trim() || !!s.px.extras_text?.trim();
}
export const stopsDone = (card: Card | null | undefined, s: Priced) => stopsOf(card, s.priceMode).every((f) => s.resolved.includes(f.code));
export const readyRow = (card: Card | null | undefined, s: Priced) => hasFee(s) && stopsDone(card, s);

/** The one line of a folded card. */
export function priceLine(s: Row): string {
  if (s.priceMode === "day_charter") {
    const parts = [s.px.half_day_rate ? `€${s.px.half_day_rate} half day` : "", s.px.full_day_rate ? `€${s.px.full_day_rate} full day` : ""].filter(Boolean);
    return parts.length ? parts.join(" · ") : "no price yet";
  }
  if (s.priceMode === "all_inclusive") return s.px.all_inclusive_total ? `€${s.px.all_inclusive_total} all-in` : "no price yet";
  const priced = (s.periods ?? []).filter((p) => String(p.fee ?? "").trim());
  if (priced.length) return `${priced.length} periods priced`;
  return s.px.charter_fee ? `€${s.px.charter_fee}` : "no price yet";
}

/** The order the yachts take, cover first and then cheapest to priciest, and
 *  the headline each would carry if George chose none. */
export function orderOf(rows: Row[], cover: number | null): { order: number[]; headline: Record<number, string> } {
  const headline: Record<number, string> = {};
  const inc = rows.map((s, i) => ({ s, i })).filter(({ s }) => !s.excluded);
  const keyOf = (s: Row) => {
    const total = allInNumber(pricingOf(s.px, s.priceMode));
    if (total != null) return total;
    const fee = Number(s.px.charter_fee);
    return Number.isFinite(fee) && fee > 0 ? fee : Number.POSITIVE_INFINITY;
  };
  const pinned = inc.find(({ i }) => i === cover);
  // Two without a price: Infinity less Infinity is no number, and they stay as they are.
  const rest = inc.filter(({ i }) => i !== cover).sort((a, b) => keyOf(a.s) - keyOf(b.s) || 0);
  if (pinned) headline[pinned.i] = "Our Recommendation";
  const n = rest.length;
  rest.forEach(({ i }, k) => {
    if (n === 1) { headline[i] = "The Considered Choice"; return; }
    const t = k / (n - 1);
    headline[i] = t <= 1 / 3 ? "The Considered Value" : t >= 2 / 3 ? "The Statement" : "The Balanced Choice";
  });
  return { order: [...(pinned ? [pinned.i] : []), ...rest.map(({ i }) => i)], headline };
}

/** "Keep only these": every other yacht is left out, and a name that is on no card is said back. */
export function keepOnly(rows: Row[], cards: Card[], typed: string): { rows: Row[]; says: string } | null {
  const key = (v: string) => (v ?? "").toLowerCase().replace(/^(m\/?y|s\/?y|m\/?s)\b[\s.:-]*/i, "").replace(/[^a-z0-9]+/g, "");
  const wanted = typed.split(/\r?\n|,|;/).map((n) => n.trim()).filter(Boolean);
  if (!wanted.length) return null;
  const wantedKeys = wanted.map(key).filter((k) => k.length >= 2);
  const cardKeys = rows.map((s, i) => key(s.vessel?.name || said(cards[i]?.vessel_name)));
  const matches = (ck: string, wk: string) => ck === wk || (wk.length >= 4 && (ck.startsWith(wk) || wk.startsWith(ck)));
  const kept = cardKeys.map((ck) => wantedKeys.some((wk) => matches(ck, wk)));
  const notFound = wanted.filter((n) => !cardKeys.some((ck) => matches(ck, key(n))));
  return {
    rows: rows.map((s, i) => ({ ...s, excluded: !kept[i] })),
    says: `Kept ${kept.filter(Boolean).length} of ${rows.length}; the rest are excluded (nothing deleted).${notFound.length ? ` Not on this proposal: ${notFound.join(", ")} - add them from the box above.` : ""} Press Save draft to keep this after a refresh.`,
  };
}

/** What a yacht will show in the client's magazine, read only. */
export function showsOf(content?: AnyRec): { groups: [string, string[]][]; cabins: [string, string][]; total: number } {
  const arr = (k: string) => (Array.isArray(content?.[k]) ? (content[k] as unknown[]).map((x) => String(x ?? "").trim()).filter(Boolean) : []);
  const cabins = cabinPairs(content?.accommodation);
  const groups = ([
    ["Distinctions", arr("distinctions")], ["Guest testimonials", arr("testimonials")], ["Water toys", arr("water_toys")], ["Highlights", arr("highlights")],
  ] as [string, string[]][]).filter(([, v]) => v.length);
  return { groups, cabins, total: groups.reduce((n, [, v]) => n + v.length, 0) + cabins.length };
}

// ── What Generate is sent ──────────────────────────────────────────────────

export function extrasPayload(s: Extras) {
  const out: { payable_at_base?: { label: string; amount?: string }[]; security_deposit?: string; free_onboard?: string[] } = {};
  const base = s.payable_at_base
    .map((p) => ({ label: p.label.trim(), amount: p.amount.trim() }))
    .filter((p) => p.label)
    .map((p) => (p.amount ? p : { label: p.label }));
  if (base.length) out.payable_at_base = base;
  const deposit = s.security_deposit.trim();
  if (deposit) out.security_deposit = deposit;
  const free = s.free_onboard.split("\n").map((x) => x.trim()).filter(Boolean);
  if (free.length) out.free_onboard = free;
  return out;
}

export function periodsPayload(s: unknown) {
  const num = (v: string) => {
    if (!v.trim()) return undefined;
    const n = Number(v.trim().replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return normPeriods(s).map((r) => {
    const label = r.label.trim(), raw = r.fee.trim(), dates = r.dates.trim(), note = r.note.trim();
    const fee = num(r.fee), apa = num(r.apa), vat = num(r.vat);
    return { keep: !!(raw || label), out: {
      label: label || "Option",
      ...(fee !== undefined ? { fee } : {}), ...(raw ? { fee_disp: raw } : {}), ...(dates ? { dates } : {}),
      ...(apa !== undefined ? { apa_pct: apa } : {}), ...(vat !== undefined ? { vat_pct: vat } : {}), ...(note ? { note } : {}),
    } };
  }).filter((r) => r.keep).map((r) => r.out);
}

export function weeksPayload(weeks: Week[]): Week[] {
  return weeks
    .map((w) => ({
      title: w.title.trim().slice(0, WEEK_LIMITS.title),
      days: w.days
        .map((d) => ({ leg: d.leg.trim().slice(0, WEEK_LIMITS.leg), note: d.note.trim().slice(0, WEEK_LIMITS.note) }))
        .filter((d) => d.leg)
        .slice(0, WEEK_LIMITS.days),
    }))
    .filter((w) => w.title && w.days.length);
}

type Whole = { whiteLabel: boolean; charterType: CharterType; crewNote: string; terms: TermsState };
const wholePayload = (w: Whole) => ({
  white_label: w.whiteLabel, charter_type: w.charterType, crew_note: w.crewNote, terms: termsObjectFromState(w.terms) ?? null,
});

export function combinedPayload(cards: Card[], rows: Row[], w: Whole & { weeks: Week[]; coverLine: string }) {
  return {
    mode: "combined" as const,
    ...wholePayload(w),
    custom_weeks: weeksPayload(w.weeks),
    cover_line: w.coverLine.trim().slice(0, COVER_LINE_MAX),
    yachts: cards.flatMap((y, i) => {
      const s = rows[i];
      if (!s || s.excluded) return [];
      const v = s.vessel, periods = periodsPayload(s.periods ?? []);
      return [{
        media_index: i, // the card's own place, so each yacht keeps its own photographs
        ...(s.manual_note?.trim() ? { manual_note: s.manual_note.trim().slice(0, NOTE_MAX) } : {}),
        ...(s.tier?.trim() ? { tier_label: s.tier.trim() } : {}),
        vessel: { name: v.name, type: v.type, spec_line: v.spec_line, embarkation: v.embarkation, disembarkation: v.disembarkation, date_from: v.date_from, date_to: v.date_to },
        pricing: pricingOf(s.px, s.priceMode),
        content: y.content || {},
        ...extrasPayload(s.extras ?? EMPTY_EXTRAS),
        ...(periods.length ? { period_options: periods } : {}),
      }];
    }),
  };
}

export function singlePayload(card: Card | null, s: SingleRow, w: Whole) {
  const v = s.vessel;
  return {
    mode: "single" as const,
    vessel: {
      name: v.name, type: v.type, spec_line: v.spec_line,
      period_line: v.period_line || undefined, price_sub: v.price_sub || undefined,
      embarkation: v.embarkation || undefined, disembarkation: v.disembarkation || undefined,
      date_from: v.date_from || undefined, date_to: v.date_to || undefined,
      gallery_slots: 4,
    },
    pricing: pricingOf(s.px, s.priceMode, "single"),
    content: card?.content || {},
    details: [],
    ...wholePayload(w),
  };
}
