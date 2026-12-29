// src/lib/helm/app-proposal.ts
// The review of a proposal as George's own app reads it and changes it
// (api/hooks/app-helm-proposal, 2026-12-29). The review itself, as the browser
// works it out, is lib/helm/review; here it is read from the request, changed
// field by field, written back in the browser's own format, and drawn.
//
// Never leaves: what the supplier wrote for the office alone, and any column
// or field that no screen shows.

import { createHash } from "node:crypto";
import { day, line, moment } from "@/lib/app-door";
import type { getRequestLight } from "@/lib/helm-admin";
import { allInNumber, computePricing, suggestDailyRate, type PricingMode } from "@/lib/helm/pricing";
import {
  CHARTER_TYPES, combinedPayload, COVER_LINE_MAX, EMPTY_EXTRAS, hasFee, NOTE_MAX, normPeriods, orderOf, priceLine, pricingOf, PX_KEYS,
  readyRow, rowsAfterAdd, rowsOf, showsOf, singleOf, singlePayload, stopsDone, stopsOf, termsObjectFromState, termsStateFromObject, TIERS,
  warnsOf, WEEK_LIMITS, type Card, type CharterType, type Extras, type Period, type Row, type SingleRow, type TermsState, type Week,
} from "@/lib/helm/review";
import { feeLabel, pricedSeasonalRates, readSeasonalRates } from "@/lib/helm/seasonal";

export type Light = NonNullable<Awaited<ReturnType<typeof getRequestLight>>>;
type AnyRec = Record<string, unknown>;
type Media = { main_url?: unknown; brochure_url?: unknown; extra_urls?: unknown };
/** One yacht under review. A single proposal's yacht has two fields more, and no periods, extras, note or headline. */
type AnyRow = Omit<Row, "vessel"> & { vessel: Row["vessel"] & { period_line?: string; price_sub?: string } };

export type Review = {
  kind: "combined" | "single";
  /** false: nothing has been read from the supplier's email yet. */
  extracted: boolean;
  cards: Card[];
  rows: AnyRow[];
  charterType: CharterType;
  crewNote: string;
  terms: TermsState;
  termsFrom: "his" | "suggested" | "none";
  whiteLabel: boolean;
  weeks: Week[];
  coverLine: string;
  video: string;
  videoOff: boolean;
  cover: number | null;
};

const rec = (v: unknown): AnyRec => (v && typeof v === "object" && !Array.isArray(v) ? (v as AnyRec) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const url = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v : null);
const TYPES = new Set<string>(CHARTER_TYPES.map(([k]) => k));
const MODES = new Set<string>(["breakdown", "plus_extras", "all_inclusive", "day_charter"]);
export const isAgent = (r: Light) => r.request_type === "travel_agent";
/** When the PDF that stands was made. */
export const madeOf = (r: Light) => (r.proposal_pdf_path ? moment(r.proposal_generated_at) : null);
export const extractionOf = (r: Light) => rec(r.extraction);

/** What the panel holds when it opens. `after`: the yachts were just read again
 *  ("extract", every card opens fresh) or some were added at the end ("add"). */
export function reviewOf(r: Light, after?: "extract" | "add"): Review {
  const ex = extractionOf(r);
  const draft = r.review_draft && typeof r.review_draft === "object" ? (r.review_draft as AnyRec) : null;
  const kind = r.mode === "combined" ? "combined" : "single";
  const combined = kind === "combined";
  const extracted = combined ? !!ex.yachts : !!r.extraction;
  const cards = combined ? (Array.isArray(ex.yachts) ? (ex.yachts as Card[]).map((c) => c ?? {}) : []) : extracted ? [ex as Card] : [];
  const fresh = after === "extract";
  const rows: AnyRow[] = combined
    ? (fresh ? rowsOf(cards, null) : after === "add" ? rowsAfterAdd(cards, draft) : rowsOf(cards, draft))
    : cards.map((c) => singleOf(c, fresh ? null : draft));

  // Only the panel for several yachts takes up what the extractor suggests.
  const offered = combined && ex.suggested_terms && Object.values(termsStateFromObject(ex.suggested_terms)).some((v) => v.trim()) ? ex.suggested_terms : null;
  const his = fresh && offered ? null : ex.terms ?? null;
  const type = [combined && fresh ? ex.suggested_charter_type : null, ex.charter_type, combined ? ex.suggested_charter_type : null].find((t) => TYPES.has(String(t)));
  return {
    kind, extracted, cards, rows,
    charterType: (type as CharterType) ?? "weekly",
    crewNote: str(ex.crew_note),
    terms: termsStateFromObject(his ?? offered),
    termsFrom: his ? "his" : offered ? "suggested" : "none",
    whiteLabel: ex.white_label === true,
    weeks: (combined && Array.isArray(draft?.weeks) ? draft.weeks : []).slice(0, WEEK_LIMITS.weeks).map((w: unknown) => ({
      title: str(rec(w).title),
      days: (Array.isArray(rec(w).days) ? (rec(w).days as unknown[]) : []).map((d) => ({ leg: str(rec(d).leg), note: str(rec(d).note) })),
    })),
    coverLine: combined ? str(draft?.cover_line).slice(0, COVER_LINE_MAX) : "",
    video: combined ? str(draft?.salon_video) : "",
    videoOff: combined && draft?.salon_video_off === true,
    cover: combined && typeof ex.featured_index === "number" ? ex.featured_index : null,
  };
}

// ── What he changed ────────────────────────────────────────────────────────

const MAX = { word: 600, list: 6000, rows: 40, url: 2000 };
class Wrong extends Error {}
const take = (v: unknown, max: number): string => { if (typeof v !== "string" || v.length > max) throw new Wrong(); return v; };
const flag = (v: unknown): boolean => { if (typeof v !== "boolean") throw new Wrong(); return v; };
const list = (v: unknown, max: number): unknown[] => { if (!Array.isArray(v) || v.length > max) throw new Wrong(); return v; };
const part = (v: unknown): AnyRec => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Wrong(); return v as AnyRec; };
/** The fields of `v`, each a text, over what stood there. A field nobody knows is refused. */
function words<T extends object>(old: T, v: unknown, known: readonly string[], max = MAX.word): T {
  const out = { ...old } as AnyRec;
  for (const [k, value] of Object.entries(part(v))) {
    if (!known.includes(k)) throw new Wrong();
    out[k] = take(value, max);
  }
  return out as T;
}

const VESSEL = ["name", "type", "spec_line", "embarkation", "disembarkation", "date_from", "date_to"];
const PRICES = PX_KEYS.filter((k) => k !== "currency");
const PERIOD: (keyof Period)[] = ["label", "dates", "fee", "apa", "vat", "note"];
const TERMS = ["included", "not_included", "obligatory_extras", "free_onboard", "security_deposit", "payment", "skipper", "cancellation", "notes"];
const EMPTY_PERIOD: Period = { label: "", dates: "", fee: "", apa: "", vat: "", note: "" };

function changedRow(row: AnyRow, v: AnyRec, card: Card, single: boolean): AnyRow {
  const out: AnyRow = { ...row };
  for (const [k, value] of Object.entries(v)) {
    if (k === "index") continue;
    else if (k === "px") out.px = words(row.px, value, PRICES);
    else if (k === "vessel") out.vessel = words(row.vessel, value, single ? [...VESSEL, "period_line"] : VESSEL);
    else if (k === "priceMode") { if (!MODES.has(String(value))) throw new Wrong(); out.priceMode = value as PricingMode; }
    else if (k === "resolved") {
      const known = new Set((card.flags ?? []).map((f) => f.code));
      out.resolved = [...new Set(list(value, MAX.rows).map((c) => take(c, 80)))].filter((c) => known.has(c) || row.resolved.includes(c));
    } else if (single) throw new Wrong();
    else if (k === "excluded") out.excluded = flag(value);
    else if (k === "manual_note") out.manual_note = take(value, NOTE_MAX);
    else if (k === "tier") { if (value !== "" && !TIERS.includes(String(value))) throw new Wrong(); out.tier = value as string; }
    else if (k === "periods") out.periods = list(value, MAX.rows).map((p) => words(EMPTY_PERIOD, p, PERIOD));
    else if (k === "extras") {
      const x = part(value), old = row.extras ?? EMPTY_EXTRAS, next: Extras = { ...old };
      for (const [f, given] of Object.entries(x)) {
        if (f === "payable_at_base") next.payable_at_base = list(given, MAX.rows).map((p) => words({ label: "", amount: "" }, p, ["label", "amount"]));
        else if (f === "security_deposit") next.security_deposit = take(given, MAX.word);
        else if (f === "free_onboard") next.free_onboard = take(given, MAX.list);
        else throw new Wrong();
      }
      out.extras = next;
    } else throw new Wrong();
  }
  return out;
}

/** The review with his changes in it, or null when they cannot be read. Only what is named changes. */
export function changed(v: Review, edits: unknown): Review | null {
  if (edits === undefined || edits === null) return v;
  try {
    const out: Review = { ...v };
    for (const [k, value] of Object.entries(part(edits))) {
      if (k === "charterType") { if (!TYPES.has(String(value))) return null; out.charterType = value as CharterType; }
      else if (k === "crewNote") out.crewNote = take(value, MAX.word);
      else if (k === "whiteLabel") out.whiteLabel = flag(value);
      else if (k === "terms") { out.terms = words(v.terms, value, TERMS, MAX.list); out.termsFrom = "his"; }
      else if (k === "yachts") {
        out.rows = [...v.rows];
        for (const y of list(value, 200).map(part)) {
          const i = y.index;
          if (typeof i !== "number" || !out.rows[i]) return null;
          out.rows[i] = changedRow(out.rows[i], y, v.cards[i], v.kind === "single");
        }
      } else if (v.kind === "single") return null;
      else if (k === "coverLine") out.coverLine = take(value, COVER_LINE_MAX);
      else if (k === "video") out.video = take(value, MAX.url).trim();
      else if (k === "videoOff") out.videoOff = flag(value);
      else if (k === "weeks") {
        out.weeks = list(value, WEEK_LIMITS.weeks).map((w) => ({
          title: take(part(w).title, WEEK_LIMITS.title),
          days: list(part(w).days, WEEK_LIMITS.days).map((d) => ({ leg: take(part(d).leg, WEEK_LIMITS.leg), note: take(part(d).note, WEEK_LIMITS.note) })),
        }));
      } else return null;
    }
    return out;
  } catch (e) {
    if (e instanceof Wrong) return null;
    throw e;
  }
}

/** Every field of a row, present and of one kind, whatever the draft held. */
const plain = (s: AnyRow) => ({
  px: { ...s.px }, priceMode: s.priceMode, resolved: [...s.resolved], vessel: { ...s.vessel },
  extras: s.extras ?? EMPTY_EXTRAS, periods: normPeriods(s.periods), excluded: s.excluded === true,
  manual_note: str(s.manual_note), tier: str(s.tier),
});

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]));
}

/** A mark for what he sees. It moves when a yacht, a number or a word of the review does. */
export function markOf(v: Review): string {
  const cards = v.cards.map((c) => [c.vessel_name, c.pricing, c.flags, c.seasonal_rates, c.period_options, c.extras, c.content]);
  const what = [v.kind, v.extracted, cards, v.rows.map(plain), v.charterType, v.crewNote.trim(), v.terms, v.whiteLabel, v.weeks, v.coverLine, v.video.trim(), v.videoOff];
  return createHash("sha256").update(JSON.stringify(sorted(what))).digest("hex").slice(0, 20);
}

/** The draft exactly as the browser saves it, so that its panel opens on it. */
export function draftOf(v: Review): AnyRec {
  if (v.kind === "single") {
    const s = v.rows[0];
    return { mode: "single", px: s.px, priceMode: s.priceMode, resolved: s.resolved, vessel: s.vessel };
  }
  return { mode: "combined", yachts: v.rows, weeks: v.weeks, cover_line: v.coverLine, salon_video: v.video.trim(), salon_video_off: v.videoOff };
}

/** What the browser keeps beside the draft, in the extraction: only what is no longer as it was. */
export function besideDraft(was: Review, now: Review, agent: boolean): AnyRec {
  const out: AnyRec = {};
  if (now.charterType !== was.charterType) out.charter_type = now.charterType;
  if (now.crewNote.trim() !== was.crewNote.trim()) out.crew_note = now.crewNote.trim();
  // Cleared is kept as cleared: with null, the extractor's suggestion would come back.
  if (JSON.stringify(now.terms) !== JSON.stringify(was.terms)) out.terms = termsObjectFromState(now.terms) ?? {};
  if (!agent && now.whiteLabel !== was.whiteLabel) out.white_label = now.whiteLabel;
  return out;
}

/** What Generate is sent. */
export function payloadOf(v: Review) {
  const whole = { whiteLabel: v.whiteLabel, charterType: v.charterType, crewNote: v.crewNote, terms: v.terms };
  return v.kind === "single"
    ? singlePayload(v.cards[0] ?? null, v.rows[0] as SingleRow, whole)
    : combinedPayload(v.cards, v.rows, { ...whole, weeks: v.weeks, coverLine: v.coverLine });
}

// ── What he sees ───────────────────────────────────────────────────────────

/** Why Generate waits, in the browser's words and as marks. */
export function waiting(v: Review, surname: boolean): { blocks: string[]; hint: string } {
  const blocks: string[] = [], says: string[] = [];
  const add = (block: string, hint: string) => { blocks.push(block); says.push(hint); };
  if (!v.extracted) add("nothing_extracted", "");
  if (v.kind === "single") {
    const s = v.rows[0];
    if (s && !stopsDone(v.cards[0], s)) add("stops", "Resolve every STOP flag above.");
    if (s && !hasFee(s)) add("no_fee", "Set a charter fee (or plus-extras).");
    if (!surname) add("no_surname", "Add a client surname.");
  } else {
    if (!surname) add("no_surname", "Add a client surname.");
    const inc = v.rows.map((s, i) => ({ s, i })).filter(({ s }) => !s.excluded);
    if (v.extracted && !inc.length) add(v.rows.length ? "all_excluded" : "no_yachts", v.rows.length ? "Every yacht is excluded: include at least one." : "");
    else if (!inc.every(({ s, i }) => readyRow(v.cards[i], s))) add("not_ready", "Every included yacht must be ready (fee set + all STOP flags resolved).");
  }
  return { blocks, hint: says.filter(Boolean).join(" ") };
}

function previewOf(s: AnyRow, kind: Review["kind"]) {
  const input = pricingOf(s.px, s.priceMode, kind), p = computePricing(input);
  return {
    fee: p.charter_fee_disp || null,
    discount: p.discount_note,
    rows: p.rows.map(([label, amount]) => ({ label, amount })),
    totalLabel: p.all_inclusive ? "All-inclusive" : "Estimated all-in total",
    total: p.all_in,
    totalNumber: allInNumber(input),
    guest4: p.per_person_4,
    guest6: p.per_person_6,
  };
}

function yachtOf(v: Review, i: number, r: Light, headline: Record<number, string>) {
  const card = v.cards[i], s = v.rows[i], single = v.kind === "single";
  const m = single
    ? { main_url: null, brochure_url: r.brochure_url, extra_urls: (Array.isArray(r.vessel_photos) ? r.vessel_photos : []).map((p: unknown) => rec(p).url) }
    : (rec(rec(r.combined_media)[String(i)]) as Media);
  const stops = stopsOf(card, s.priceMode), shows = showsOf(card.content), out = s.excluded === true;
  return {
    index: i,
    name: s.vessel.name || str(card.vessel_name?.value) || "(unnamed)",
    edit: plain(s),
    ready: readyRow(card, s),
    hasFee: hasFee(s),
    cover: v.cover === i,
    line: single ? null : priceLine(s as Row),
    headline: headline[i] ?? null,
    preview: previewOf(s, v.kind),
    stops: stops.map((f) => ({ code: f.code, message: str(f.message), done: s.resolved.includes(f.code) })),
    resolveFirst: !out && !stopsDone(card, s),
    warnings: warnsOf(card).map((f) => ({ code: f.code, message: str(f.message) })),
    sources: Object.fromEntries(["charter_fee", "apa_pct", "apa_amount", "vat_pct", "vat_amount", "all_inclusive_total", "extras_text"].map((k) => {
      const f = card.pricing?.[k], found = f?.value !== null && f?.value !== undefined;
      return [k, { confidence: (found || k === "all_inclusive_total") && k !== "extras_text" ? f?.confidence ?? null : null, snippet: str(f?.snippet) || null }];
    })),
    rates: readSeasonalRates(card.seasonal_rates).map((x) => ({ label: x.label, fee: x.fee, says: feeLabel(x.fee), snippet: x.snippet || null })),
    split: pricedSeasonalRates(card.seasonal_rates).map((x) => ({ label: x.label, weekly: x.fee, says: `${feeLabel(x.fee)}/wk`, daily: String(suggestDailyRate(x.fee)) })),
    shows: { total: shows.total, groups: shows.groups.map(([label, items]) => ({ label, items })), cabins: shows.cabins.map(([name, what]) => ({ name, text: what || null })) },
    book: str(card.dossier_key) || null,
    photo: url(m.main_url),
    photos: (Array.isArray(m.extra_urls) ? m.extra_urls : []).map(url).filter((u): u is string => !!u),
    brochure: url(m.brochure_url),
  };
}

export function faceOf(v: Review, r: Light) {
  const agent = isAgent(r), surname = !!r.client_surname, combined = v.kind === "combined";
  const { order, headline } = combined ? orderOf(v.rows as Row[], v.cover) : { order: v.rows.map((_, i) => i), headline: {} };
  const { blocks, hint } = waiting(v, surname);
  const count = rec(extractionOf(r).reconciliation), found = combined && typeof count.detected === "number";
  return {
    was: markOf(v),
    kind: v.kind,
    supplier: !!r.supplier_raw,
    extracted: v.extracted,
    surname,
    agent,
    charterType: v.charterType, crewNote: v.crewNote, terms: v.terms, termsFrom: v.termsFrom,
    whiteLabel: agent || v.whiteLabel,
    coverLine: v.coverLine, video: v.video, videoOff: v.videoOff, weeks: v.weeks,
    count: found ? {
      detected: count.detected as number, extracted: Number(count.extracted) || 0,
      missing: (Array.isArray(count.missing) ? count.missing : []).map(String),
    } : null,
    yachts: v.rows.map((_, i) => yachtOf(v, i, r, headline)),
    order,
    included: order.length,
    can: blocks.length === 0,
    blocks, hint,
  };
}

const SENT = new Set(["sent", "in_conversation", "negotiating", "won"]);

/** Everything beside the review: what was made, the letter, the editions, the five steps. */
export function aroundOf(r: Light) {
  const ex = extractionOf(r), agent = isAgent(r), pdf = !!r.proposal_pdf_path, status = String(r.status ?? "");
  const salon = rec(ex.salon), editionNo = Number(ex.edition_no) >= 1 ? Number(ex.edition_no) : 1;
  const yachts = Array.isArray(ex.yachts) ? ex.yachts.length : 0, sent = SENT.has(status);
  const step = !r.supplier_raw ? "yachts" : !yachts ? "review" : !pdf ? "edition" : "send";
  const next: Record<string, string> = {
    yachts: "Bring the yachts in: import the supplier emails",
    review: "Extract the yachts: one card per boat, you confirm the numbers",
    edition: "Generate the edition: magazine + PDF from your review",
    send: sent ? "Sent: watch replies and the Salon signals below" : "Send it to the client",
  };
  return {
    status,
    wonNote: line(r.won_reason, 1000),
    lostWhy: line(r.lost_reason, 1000),
    made: pdf ? { at: madeOf(r) } : null,
    letter: pdf ? {
      to: line(r.client_email, 200), subject: str(r.email_subject), body: str(r.email_intro),
      sent: !!r.gmail_thread_id || sent, remind: status === "sent" ? day(r.follow_up_at) : null,
    } : null,
    opened: pdf ? { times: Number(salon.views) || 0, first: moment(salon.first_at) } : null,
    edition: {
      no: editionNo, yachts, can: r.mode === "combined" && pdf && !agent,
      history: (Array.isArray(ex.edition_history) ? ex.edition_history : []).map(rec).map((h) => ({
        no: Number(h.no) || 0, closed: day(h.closed_at), kept: h.replaced === false, yachts: (Array.isArray(h.yachts) ? h.yachts : []).map(String),
      })).reverse(),
    },
    steps: [
      { key: "request", title: "The request", done: true },
      { key: "yachts", title: "Yachts in", done: !!r.supplier_raw },
      { key: "review", title: "Review", done: yachts > 0 },
      { key: "edition", title: "The edition", done: pdf },
      { key: "send", title: "Send & follow", done: sent },
    ],
    next: { step, says: next[step] },
  };
}
