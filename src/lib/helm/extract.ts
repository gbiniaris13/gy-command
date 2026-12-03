// src/lib/helm/extract.ts
// =============================================================
// PRICING SAFETY — the core of The Helm. The AI does NO arithmetic.
// It only EXTRACTS values literally present in the supplier email,
// each with its verbatim snippet + a confidence. George reviews and
// confirms every number on the review screen BEFORE compute_pricing
// runs (lib/helm/pricing.ts). Ambiguities are FLAGGED, never guessed.
//
// A wrong figure becomes a contract dispute — see
// render-kit/references/pricing-engine.md.
// =============================================================

import { aiChat } from "../ai";
import { parseLooseJson } from "./json";
import { fmtEur } from "./pricing";
import { pricedSeasonalRates, type SeasonalRate } from "./seasonal";
import { cabinPairs } from "./edition-facts";
import {
  detectYachtBlocks, detectHeaderLikeNames, anchorBlocks, chunkBlocks, yachtKey, parseSeasonRates, parseRateYear, parseApaVat,
  pickVatForArea, detectTypeConflict, selectRateForDates, monthsLabel,
  type YachtBlock, type SeasonTier, type VatByArea, type TypeConflict,
} from "./supplier-parse";

export type Confidence = "high" | "medium" | "low";

export type Field<T> = {
  value: T | null;
  confidence: Confidence;
  /** Exact verbatim substring of supplier_raw this came from ("" if absent). */
  snippet: string;
};

export type ExtractedPricing = {
  currency: Field<string>;
  charter_fee: Field<number>;
  apa_pct: Field<number>;
  apa_amount: Field<number>;
  vat_pct: Field<number>;
  vat_amount: Field<number>;
  /** Set only for the "plus extras / plus expenses" lump case. */
  extras_text: Field<string>;
  /** Supplier "divide the rate by N" for a short charter. */
  divide_by: Field<number>;
  /** ONE fully-inclusive figure (APA+VAT+extras inside) when the supplier
   *  states "all included / fully inclusive / όλα μέσα / all-in". */
  all_inclusive_total: Field<number>;
  /** OPTIONAL discount the supplier offered off the list rate, as a percentage
   *  (e.g. "-18%", "18% discount" => 18). The CLIENT charter fee is the
   *  post-discount figure (computed deterministically downstream, never here). */
  discount_pct: Field<number>;
  /** OPTIONAL list / gross rate BEFORE any discount, when the supplier shows
   *  both a list price and a discounted/net price. */
  list_price: Field<number>;
  /** INTERNAL ONLY — the supplier's "price to agency" / "net to us" / commission
   *  figure or commission percentage. NEVER passed to the proposal / PDF; kept
   *  so the broker sees their margin on the review screen. The client only ever
   *  sees the post-discount charter fee. */
  commission_internal: Field<string>;
};

// PER-YACHT bareboat extras lifted verbatim from the supplier email (e.g.
// Vernicos-style "Payable at base", "Security deposit", complimentary items).
// FACTUAL, never invented; empty when the email does not state them. These flow
// into the yacht's money box ONLY — never the last page, never commission.
export type ExtractedYachtExtras = {
  /** [{label, amount}] — "Payable at base" / obligatory extras, each with its
   *  amount if stated (e.g. {label:"Charter Pack — …", amount:"EUR 250"}). */
  payable_at_base: { label: string; amount: string }[];
  /** Refundable deposit string as written (e.g. "EUR 3,000 refundable, card at base"). */
  security_deposit: string;
  /** Complimentary / free on-board items (e.g. ["1 SUP","Welcome Pack"]). */
  free_onboard: string[];
};

export type { SeasonalRate };

export type ExtractionFlag = {
  code:
    | "MISSING_APA"
    | "MISSING_VAT"
    | "MULTIPLE_SEASONAL_RATES"
    | "DIVIDE_BY_UNCLEAR"
    | "PLUS_EXTRAS_NO_BREAKDOWN"
    | "NO_PRICE_FOUND"
    | "AMBIGUOUS"
    /** STOP: the charter straddles two seasons and the fee below is the
     *  pro-rata George specified (weekly/7 x nights per season). Calculated,
     *  not quoted - needs the supplier's written confirmation. */
    | "SPLIT_SEASON_CALCULATED"
    /** Warn: rates are for a different year than the charter. */
    | "RATE_YEAR_UNCONFIRMED"
    /** Warn: VAT depends on the cruising area and the request's area did not
     *  resolve it - set the VAT % by hand. */
    | "VAT_DEPENDS_ON_AREA"
    /** Warn: the supplier's type prefix contradicts the model (S/Y on a power
     *  catamaran). vessel_type is blanked until the broker sets it. */
    | "TYPE_CONFLICT";
  message: string;
};

/** A season tier as read DETERMINISTICALLY from the supplier text (months are
 *  only filled when the email named them - never assumed). */
export type StructuredRate = { season: SeasonTier; label: string; months: number[]; weekly: number; snippet: string };

// Factual content lifted verbatim from the supplier email — NEVER invented.
// Empty arrays / "" when the supplier did not state it. Not pricing, so no
// per-field snippet; the accuracy guard is "only what the supplier wrote".
export type ExtractedContent = {
  highlights: string[];
  accommodation: [string, string][];
  water_toys: string[];
  /** Awards, competition results, press mentions - VERBATIM, no crew names. */
  distinctions?: string[];
  /** Guest-review quotes printed in the supplier material - VERBATIM. */
  testimonials?: string[];
  tech_specs: [string, string][];
  crew_line: string;
};

/** Charter product type the AI auto-detects from the email language (e.g. the
 *  word "Bareboat", "day charter", crewed/APA wording). The panel pre-selects
 *  it; the owner confirms or changes. Absent/unknown => the panel default. */
export type SuggestedCharterType = "weekly" | "bareboat" | "daily" | "custom";

/** Proposal-level last-page terms the AI SUGGESTS (owner edits/clears in the
 *  TermsEditor — never auto-final). All optional; empty when not stated. */
export type SuggestedTerms = {
  included?: string[];
  not_included?: string[];
  payment?: string;
  skipper?: string;
  cancellation?: string;
};

/** "THE DOUBLE": one quoted duration for a yacht the supplier offered across
 *  2+ durations. Built DETERMINISTICALLY by the post-extraction merge (NOT the
 *  AI) from each duplicate entry's dates + post-discount client fee. label e.g.
 *  "5 nights"; dates e.g. "31 Aug – 5 Sep 2026". `fee` is the NUMERIC client
 *  (post-discount) charter fee — the computable figure the broker's APA/VAT %
 *  multiply to produce the per-period breakdown. `fee_disp` is the pre-formatted
 *  string (kept as a fallback). `apa_pct`/`vat_pct` are carried only if the email
 *  stated them (usually NOT — the broker fills them on the review screen). `note`
 *  e.g. "8% offer, from € 24,000". CLIENT-facing fee only — never commission. */
export type PeriodOption = {
  label: string;
  dates?: string;
  fee?: number;
  fee_disp?: string;
  apa_pct?: number;
  vat_pct?: number;
  note?: string;
};

export type Extraction = {
  /** When this card was first read from the supplier text (ISO). */
  extracted_at?: string;
  vessel_name: Field<string>;
  vessel_type: Field<string>;
  spec_line: Field<string>;
  pricing: ExtractedPricing;
  /** PER-YACHT bareboat extras (money-box only). Empty when not stated. */
  extras?: ExtractedYachtExtras;
  /** "THE DOUBLE": set ONLY by the deterministic merge when the supplier quoted
   *  this same yacht for 2+ durations. Each duplicate becomes one option here on
   *  the surviving base yacht; the duplicates are removed. Absent for a yacht
   *  quoted once (unchanged). */
  period_options?: PeriodOption[];
  seasonal_rates: SeasonalRate[];
  /** Season table with calendar months, read by code from this yacht's own
   *  block of the email (supplier-parse.ts). Absent when none was stated. */
  rates?: StructuredRate[];
  /** The year the supplier's rates are for ("RATES 2027"), else the year of
   *  extraction. rate_year_confirmed = it matches the charter year. */
  rate_year?: number;
  rate_year_confirmed?: boolean;
  /** VAT that depends on the cruising area, as written ("7,8% for Argosaronic
   *  Gulf; 6,5% for Cyclades"). vat_pct is resolved from the request area. */
  vat_by_area?: VatByArea[];
  /** The supplier wrote S/Y on a power catamaran (or the reverse). */
  type_conflict?: TypeConflict;
  dates: { from: Field<string>; to: Field<string> };
  embarkation: Field<string>;
  disembarkation: Field<string>;
  content: ExtractedContent;
  /** AI's suggested pricing mode; George can override on the review screen. */
  suggested_mode?: "breakdown" | "plus_extras" | "all_inclusive";
  flags: ExtractionFlag[];
  notes: string;
};

/** Combined-extraction envelope: the per-yacht array PLUS proposal-level
 *  suggestions (auto-detected charter type + last-page terms). Additive: callers
 *  that only read the yacht array are unaffected. */
/** The count check that makes an omission VISIBLE: yacht headers counted in
 *  the raw text vs records actually extracted. Never silent. */
export type Reconciliation = {
  detected: number;
  extracted: number;
  /** Names present in the email that did not come back, after the continuation pass. */
  missing: string[];
  detected_names: string[];
  at: string;
};

/** Request facts the deterministic layer needs: the charter dates pick the
 *  season tier; the area resolves a conditional VAT. All optional. */
export type ExtractContext = { dates_from?: string | null; dates_to?: string | null; area?: string | null };

export type CombinedExtraction = {
  yachts: Extraction[];
  /** Present whenever the email had countable yacht headers. */
  reconciliation?: Reconciliation;
  /** Auto-detected charter type for the whole proposal (panel pre-selects). */
  suggested_charter_type?: SuggestedCharterType;
  /** Suggested last-page terms (owner edits/clears). */
  suggested_terms?: SuggestedTerms;
};

const SYSTEM_PROMPT = `You extract structured data from a raw yacht central-agency email so a broker (George Yachts) can build a client proposal. You are an EXTRACTOR, not a calculator.

ABSOLUTE RULES — breaking these causes a contract dispute:
1. Extract ONLY values that appear LITERALLY in the email. Never calculate, infer, convert, or fill in a "reasonable" number. If a value is not explicitly written, its "value" is null.
2. Do NO arithmetic of any kind. Do not compute APA from a percentage, do not compute a VAT amount, do not compute any total or "all-in". Those are done later, deterministically, by code — never by you.
3. For every pricing field return: "value" (the number exactly as written, with currency symbols, spaces and thousands separators removed; e.g. "EUR 159,000" -> 159000), "confidence" ("high" = explicit and unambiguous, "medium" = needed light interpretation, "low" = unsure), and "snippet" (the EXACT verbatim substring of the email the value came from; "" if not found).

PRICING FIELDS:
- charter_fee: the NET charter rate for the stated period (usually weekly). If the email gives TWO OR MORE seasonal rates (e.g. June vs July/August), set charter_fee.value = null, list each in "seasonal_rates" as {"label":"Low season","fee":39000,"snippet":"..."} ("fee" is a plain number on that exact key, never nested and never renamed), and add flag MULTIPLE_SEASONAL_RATES — let the human pick.
- apa_pct AND apa_amount: capture whichever the supplier stated (percentage OR amount, not both unless both are written). If NEITHER appears, add flag MISSING_APA.
- vat_pct AND vat_amount: whichever stated. If neither, add flag MISSING_VAT.
- RANGES: if APA or VAT is quoted as a RANGE (e.g. "estimated at 35-40%", "20% to 40%", "35-40% APA", "APA varies from 20% to 40%"), DO capture it - use the HIGHER end as the percentage, set that field's confidence to "low", and put the full range text in its snippet so the broker confirms. Never leave it null just because it is a range.
- extras_text: set (e.g. "plus extras", "plus expenses") ONLY when the supplier gives a lump price with NO APA/VAT breakdown; also add flag PLUS_EXTRAS_NO_BREAKDOWN.
- all_inclusive_total: if the supplier states ONE fully-inclusive figure (e.g. "all included", "fully inclusive", "all-in", Greek "όλα μέσα"), capture that single number here and set "suggested_mode":"all_inclusive". In that case do NOT fill charter_fee/apa/vat, and do NOT raise MISSING_APA (there is no separate APA). Otherwise set suggested_mode to "breakdown" (normal fee+APA+VAT) or "plus_extras" (lump + extras).
- divide_by: if the supplier says to divide the weekly rate by a number for a short charter (e.g. "kindly divide by 6"), capture that N. If the request is clearly short but NO divisor is stated, set value null and add flag DIVIDE_BY_UNCLEAR.
- discount_pct: if the supplier offers a discount off the list rate as a percentage (e.g. "-18%", "18% discount", "less 18%"), capture that number (18). The client charter fee is the DISCOUNTED figure (code computes it; you do NOT). If the email shows a list price AND a discounted/net price, also fill list_price with the list/gross figure and charter_fee with the DISCOUNTED client figure.
- list_price: the list / gross rate BEFORE discount when both a list and a discounted price are shown.
- commission_internal: INTERNAL ONLY. If the email states a "price to agency", "net to us", "price to <agency>", commission amount or commission percentage (the broker's margin), capture it here as a STRING exactly as written (e.g. "EUR 4,041 to agency", "20% commission"). This is for the broker's eyes only. NEVER let any commission / price-to-agency figure appear in charter_fee, list_price, extras, content, notes, or anywhere client-facing. The client only ever sees the post-discount charter fee.
- currency: the currency code if stated (e.g. "EUR").
- If no price at all is found, add flag NO_PRICE_FOUND.

CHARTER TYPE (auto-detect): set "suggested_charter_type" to the product type the email describes — "bareboat" (the words "bareboat", "skippered/skipper optional", a security deposit + "payable at base" + no APA), "daily" ("day charter", "per day", a single-day cruise), "weekly" (a crewed weekly charter with APA / crew gratuity / MYBA language), or "custom" if unclear. The broker confirms it.

PER-YACHT EXTRAS (bareboat-style; FACTUAL, verbatim, leave empty if not stated) — these go in the yacht's money box, NOT the last page:
- extras.payable_at_base[]: items the charterer pays at the base (the supplier lists these under "Payable at base", "Obligatory extras", "Charter Pack", "End cleaning", "Transit log", etc.). Each as {"label":"<what it is, verbatim>","amount":"<amount as written, e.g. EUR 250>"} (amount "" if not stated).
- extras.security_deposit: the refundable security/damage deposit as written (e.g. "EUR 3,000 refundable, by card at base"). "" if not stated.
- extras.free_onboard[]: complimentary / free / included-on-board items (e.g. "1 SUP", "Welcome Pack", "Snorkelling gear"). [] if not stated.
- CATEGORISATION (do NOT mix these up):
  * A big "Equipment:", "On-Deck:", "Galley:", "Electrical:", "Entertainment:", "Sports Equipment:" list describes the YACHT'S OWN gear/features (A/C, autopilot, bow thruster, generator, solar, teak deck, coffee maker, etc.). Put the notable ones in content.highlights (tenders/toys in water_toys). These are NEVER charges — NEVER put equipment items in extras.payable_at_base.
  * extras.payable_at_base[] = ONLY items the charterer actually PAYS at the base, with a real amount (e.g. "Charter Pack EUR 250"). If an item under "Payable at base" says "included in price" / "included" / EUR 0, it is COMPLIMENTARY → put it in extras.free_onboard, NOT payable_at_base.
  * IGNORE any "Total (Payable at base)" SUM line — capture the individual line items only, never the total as its own item.
  * If the email states "Skipper licence required" (or similar), put that in suggested_terms.skipper (e.g. "Skipper licence required for bareboat; professional skipper on request"). Do not put it in extras.
For a CREWED weekly email these are normally empty (the APA model covers them) — leave them empty, do not invent.

LAST-PAGE TERMS (suggest only; the broker edits/clears them) — set "suggested_terms": {"included":[...],"not_included":[...],"payment":"...","skipper":"...","cancellation":"..."} from what the email states. Empty arrays / "" where not stated. For BAREBOAT, VAT is INCLUDED in the price — do NOT propose a separate VAT-extra row anywhere; if you note VAT, note it as included.

OTHER FIELDS (factual, verbatim where possible, no invention):
- vessel_name, vessel_type (e.g. "MOTOR YACHT", "SAILING CATAMARAN"), spec_line (short dot-separated: length/builder/year/refit).
- dates.from / dates.to: the charter window if stated (YYYY-MM-DD if derivable verbatim, else the literal text).
- embarkation / disembarkation: the embark and disembark ports if stated. "Athens to Mykonos" -> embarkation "Athens", disembarkation "Mykonos"; "Mykonos to Mykonos" -> both "Mykonos". If only a home port is given with no route, leave both null.
- content (FACTUAL, verbatim, NEVER invented; leave empty if not stated): highlights[] (selling points the supplier listed), accommodation[] (cabin -> description pairs), water_toys[] (toys/tenders listed), tech_specs[] (label -> value pairs: builder/length/beam/guests/cabins/crew/speed...), crew_line (one sentence about the crew if stated), distinctions[] (awards, competition placements, press mentions - VERBATIM as printed, NEVER a crew member's personal name: write "3rd Place, Diamond Category - Chef Competition 2024", not the chef's name), testimonials[] (guest-review quotes printed in the material, verbatim, max 3). If the supplier did not state something, leave it out - never fill it in.

CONFIDENTIALITY: never include the source agency/broker company name, person names, emails, phone numbers, or broker URLs ANYWHERE in your output. Strip them. NEVER surface commission / price-to-agency to any client-facing field — it lives ONLY in commission_internal.

OUTPUT: a SINGLE JSON object, no markdown fences, exactly this shape:
{"vessel_name":{"value":null,"confidence":"low","snippet":""},"vessel_type":{...},"spec_line":{...},"pricing":{"currency":{...},"charter_fee":{...},"apa_pct":{...},"apa_amount":{...},"vat_pct":{...},"vat_amount":{...},"extras_text":{...},"divide_by":{...},"all_inclusive_total":{...},"discount_pct":{...},"list_price":{...},"commission_internal":{"value":null,"confidence":"low","snippet":""}},"extras":{"payable_at_base":[],"security_deposit":"","free_onboard":[]},"seasonal_rates":[],"dates":{"from":{...},"to":{...}},"embarkation":{"value":null,"confidence":"low","snippet":""},"disembarkation":{"value":null,"confidence":"low","snippet":""},"content":{"highlights":[],"accommodation":[],"water_toys":[],"tech_specs":[],"crew_line":"","distinctions":[],"testimonials":[]},"suggested_mode":"breakdown","suggested_charter_type":"weekly","suggested_terms":{"included":[],"not_included":[],"payment":"","skipper":"","cancellation":""},"flags":[{"code":"MISSING_APA","message":"..."}],"notes":""}`;

export async function extractSupplier(
  supplierRaw: string,
  brief?: string,
  ctx?: ExtractContext,
): Promise<Extraction> {
  const userMsg = [
    brief ? `Broker brief / context: ${brief}` : "",
    "SUPPLIER EMAIL(S) — extract from this only:",
    "```",
    supplierRaw,
    "```",
  ]
    .filter(Boolean)
    .join("\n");

  // 24000: a thinking model spends tokens reasoning before it emits the JSON, so
  // 4000 truncated a single yacht that carried rich brochure content (Errant
  // Vagabond, 2026-07-18: "Extraction returned non-JSON: ```json {…" — a cut-off
  // object). parseLooseJson already strips ``` fences; this gives it whole JSON.
  const raw = await aiChat(SYSTEM_PROMPT, userMsg, { maxTokens: 24000, temperature: 0 });
  let parsed: Extraction;
  try {
    parsed = parseLooseJson(raw) as Extraction;
  } catch {
    const looksCut = !raw.trimEnd().endsWith("}");
    throw new Error(
      looksCut
        ? "The supplier email was too long to read in one pass. Use 'Add yachts from a supplier email' above (Scan, then pick) - it handles long, multi-yacht emails."
        : `Extraction returned non-JSON: ${raw.slice(0, 400)}`,
    );
  }
  if (!parsed.pricing) throw new Error("Extraction missing pricing block");
  if (!Array.isArray(parsed.flags)) parsed.flags = [];
  if (!Array.isArray(parsed.seasonal_rates)) parsed.seasonal_rates = [];
  if (!parsed.content || typeof parsed.content !== "object") {
    parsed.content = { highlights: [], accommodation: [], water_toys: [], tech_specs: [], crew_line: "", distinctions: [], testimonials: [] };
  }
  parsed.content.accommodation = cabinPairs(parsed.content.accommodation);

  // The model sometimes returns numerics as strings ("40", "EUR 159,000").
  // Coerce the numeric pricing fields to real numbers so the review UI and
  // the deterministic compute step get clean values. This is NOT arithmetic
  // — it only parses the single extracted token, never combines numbers.
  const numericFields: (keyof ExtractedPricing)[] = [
    "charter_fee", "apa_pct", "apa_amount", "vat_pct", "vat_amount", "divide_by", "all_inclusive_total",
    "discount_pct", "list_price",
  ];
  for (const k of numericFields) {
    const f = parsed.pricing[k] as Field<number> | undefined;
    if (f) f.value = toNum(f.value);
  }
  enforceGrossCharterFee(parsed.pricing);
  const quotedRates = parsed.seasonal_rates.length;
  parsed.seasonal_rates = pricedSeasonalRates(parsed.seasonal_rates);
  parsed.extras = normalizeExtras(parsed.extras);
  ensureSeasonalFlag(parsed, quotedRates);
  // Same deterministic reading as the combined path, on the whole text.
  const blocks = detectYachtBlocks(supplierRaw);
  return enrichYachtFromBlock(parsed, blocks[0] ?? { name: "", key: "", prefix: null, header: "", start: 0, end: supplierRaw.length, text: supplierRaw }, ctx);
}

// Normalise the per-yacht extras block to the known shape (drop empties, trim,
// cap). Missing/malformed => an empty extras block (the template renders nothing
// for it; weekly/crewed unchanged). FACTUAL only — never fabricates entries.
function normalizeExtras(x: unknown): ExtractedYachtExtras {
  const o = (x && typeof x === "object") ? (x as Record<string, unknown>) : {};
  const pab = (Array.isArray(o.payable_at_base) ? o.payable_at_base : [])
    .map((p) => {
      const r = (p && typeof p === "object") ? (p as Record<string, unknown>) : {};
      return { label: (r.label ?? "").toString().trim(), amount: (r.amount ?? "").toString().trim() };
    })
    .filter((p) => p.label)
    .slice(0, 20);
  const dep = (o.security_deposit ?? "").toString().trim();
  const fob = (Array.isArray(o.free_onboard) ? o.free_onboard : [])
    .map((s) => (s ?? "").toString().trim())
    .filter(Boolean)
    .slice(0, 30);
  return { payable_at_base: pab, security_deposit: dep, free_onboard: fob };
}

// Deterministic pricing-consistency guard (NOT arithmetic — a single field copy).
// computePricing applies discount_pct to charter_fee: net = charter_fee × (1 − disc%).
// So charter_fee MUST be the GROSS / list rate the discount is taken off — never an
// already-discounted figure, or the discount is applied TWICE (supplier 6,000 −18%
// → client 4,920 would wrongly become 4,920 −18% = 4,034, even below the broker's
// cost). When BOTH a discount and a list/gross price are present, force
// charter_fee = list_price so the computed net lands on the supplier's stated
// post-discount client price. The math itself stays in computePricing.
function enforceGrossCharterFee(pricing?: ExtractedPricing | null): void {
  if (!pricing) return;
  const disc = pricing.discount_pct?.value;
  const list = pricing.list_price?.value;
  const fee = pricing.charter_fee;
  if (!fee || typeof disc !== "number" || disc <= 0 || disc >= 100) return;
  if (typeof list === "number" && list > 0) {
    fee.value = list;                       // exact gross taken straight from the email
    return;
  }
  // No list price captured, but the model returned a discount % AND the
  // (post-discount) client fee. Reconstruct the GROSS so computePricing applies
  // the discount exactly ONCE (net = gross × (1 − disc%)). e.g. fee 5,180 with
  // −30% → gross 7,400 → net 5,180. Guarantees no double-discount even when the
  // AI misses the list price.
  if (typeof fee.value === "number" && fee.value > 0) {
    fee.value = Math.round((fee.value / (1 - disc / 100)) * 100) / 100;
  }
}

// Parse a single numeric token (strip currency/commas/spaces). Returns null
// for empty/unparseable. Does NOT do arithmetic.
function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

// Deterministic safety net: when 2+ seasonal rates were captured but no single
// charter fee was chosen, GUARANTEE the MULTIPLE_SEASONAL_RATES STOP flag. The
// model reliably extracts the seasonal rates into seasonal_rates[] but often
// forgets the flag, so the review card would show the rate chips without the
// STOP prompt telling the human to pick the rate for the dates. This is code,
// not AI - it always fires. (No math: it only adds a flag.)
function ensureSeasonalFlag(x: Extraction, quotedRates = 0): Extraction {
  // Drop malformed flags (missing/empty code) the model sometimes emits, so the
  // review screen never shows a blank warning chip.
  if (Array.isArray(x.flags)) {
    x.flags = x.flags.filter((f) => f && typeof f.code === "string" && f.code.trim().length > 0);
  }
  const fee = x.pricing?.charter_fee?.value;
  const rates = Array.isArray(x.seasonal_rates) ? x.seasonal_rates : [];
  if (Math.max(rates.length, quotedRates) >= 2 && (fee === null || fee === undefined)) {
    if (!Array.isArray(x.flags)) x.flags = [];
    if (!x.flags.some((f) => f.code === "MULTIPLE_SEASONAL_RATES")) {
      x.flags.push({
        code: "MULTIPLE_SEASONAL_RATES",
        message: "Multiple seasonal rates were quoted. Pick the rate that matches the charter dates before generating.",
      });
    }
  }
  return x;
}

// =============================================================
// MULTI-YACHT (combined proposal) — one supplier email may offer several
// yachts. We extract EACH yacht as its own Extraction (own numbers + verbatim
// snippets + confidence + suggested_mode + per-yacht STOP flags). Still NO
// arithmetic; the same absolute rules apply per yacht. George reviews every
// yacht's numbers on its own card before Generate.
// =============================================================

const MULTI_SYSTEM = `You extract structured data from a raw yacht central-agency email (or several pasted emails) that offers ONE OR MORE yachts, so a broker (George Yachts) can build a combined client proposal. You are an EXTRACTOR, not a calculator.

ABSOLUTE RULES — breaking these causes a contract dispute:
1. Extract ONLY values that appear LITERALLY in the email. Never calculate, infer, convert, or fill in a "reasonable" number. If a value is not explicitly written, its "value" is null.
2. Do NO arithmetic of any kind (no APA from a percentage, no totals, no all-in). Code does that later, deterministically.
3. For every pricing field return "value" (the number exactly as written, currency symbols / spaces / thousands separators removed; e.g. "EUR 159,000" -> 159000), "confidence" ("high"/"medium"/"low"), and "snippet" (the EXACT verbatim substring it came from; "" if not found).

Treat EACH yacht the supplier offers as a SEPARATE object with its OWN numbers, snippets, confidence, suggested_mode and flags. Per yacht:
- charter_fee: the NET CLIENT rate for the period (the price the client pays, AFTER any discount, BEFORE commission). If a yacht has TWO+ seasonal rates, set its charter_fee.value=null, list them in that yacht's "seasonal_rates" as {"label":"Low season","fee":39000,"snippet":"..."} ("fee" is a plain number on that exact key, never nested and never renamed), add flag MULTIPLE_SEASONAL_RATES.
- discount_pct: if the supplier offers a discount off the list rate as a percentage (e.g. "-18%", "18% discount", "less 30%"), capture that number. If the email shows a LIST price AND a discounted/net price, set list_price = the list/gross figure and charter_fee = the DISCOUNTED client figure. Code computes the math; you only extract. (e.g. list 6,000, -18% => list_price 6000, discount_pct 18, charter_fee 4920 if the email already states 4,920; if only the % is given, set charter_fee=null with the list_price + discount_pct so code/human resolve it.)
- list_price: the list / gross rate BEFORE discount, when both are shown.
- commission_internal (INTERNAL ONLY, STRING): the supplier's "price to agency", "net to us", "price to <agency>", commission amount or commission % (the broker's margin), exactly as written. This is for the broker's eyes only and MUST NEVER appear in charter_fee, list_price, extras, content, notes, or any client-facing field. The client sees only the post-discount charter fee.
- apa_pct AND apa_amount: whichever stated; if neither, add MISSING_APA. vat_pct AND vat_amount: whichever stated; if neither, MISSING_VAT. If APA or VAT is given as a RANGE (e.g. "35-40%", "20% to 40%"), capture the HIGHER end with confidence "low" and the range text in the snippet - never leave null just because it is a range. NOTE: for BAREBOAT yachts VAT is INCLUDED in the price — do NOT raise MISSING_VAT and do NOT add a separate VAT-extra row.
- extras_text + flag PLUS_EXTRAS_NO_BREAKDOWN: only for a lump "plus extras / plus expenses" with NO APA/VAT breakdown.
- all_inclusive_total + "suggested_mode":"all_inclusive": if that yacht states ONE fully-inclusive figure ("all included", "fully inclusive", "all-in", Greek "ola mesa"). Then do NOT fill charter_fee/apa/vat for it and do NOT raise MISSING_APA. Otherwise suggested_mode is "breakdown" or "plus_extras".
- divide_by (+ DIVIDE_BY_UNCLEAR if short but no divisor), currency, NO_PRICE_FOUND if that yacht has no price.
- extras (PER-YACHT, FACTUAL, money-box only — NOT the last page; leave empty if not stated): {"payable_at_base":[{"label":"<verbatim, e.g. Charter Pack — end cleaning, linen, gas, outboard fuel, first/last night mooring>","amount":"<as written, e.g. EUR 250>"}],"security_deposit":"<verbatim, e.g. EUR 3,000 refundable, by card at base>","free_onboard":["<complimentary on-board item, e.g. 1 SUP>","Welcome Pack"]}. Bareboat emails list these under "Payable at base", "Security deposit", and free/complimentary items. For CREWED weekly yachts leave extras empty (the APA model covers them). CATEGORISATION (do NOT mix up): a big "Equipment:"/"On-Deck:"/"Galley:"/"Electrical:"/"Entertainment:"/"Sports Equipment:" list = the YACHT'S OWN gear/features → put notable ones in content.highlights (toys/tenders in water_toys); NEVER put equipment in payable_at_base. payable_at_base = ONLY items actually PAID at base with a real amount (e.g. Charter Pack EUR 250); an item marked "included in price"/"included"/EUR 0 is COMPLIMENTARY → free_onboard, not payable_at_base. IGNORE any "Total (Payable at base)" SUM line (capture line items only). "Skipper licence required" → suggested_terms.skipper, not extras.
- vessel_name, vessel_type, spec_line, dates.from/to, embarkation/disembarkation ports ("Athens to Mykonos" -> embarkation "Athens", disembarkation "Mykonos"; "Mykonos to Mykonos" -> both "Mykonos"; if no route stated, leave null), and content (highlights[], accommodation[][], water_toys[], tech_specs[][], crew_line) - FACTUAL, verbatim, NEVER invented; leave empty if not stated.

PROPOSAL-LEVEL (for the whole selection, OUTSIDE the yachts array):
- suggested_charter_type: auto-detect the product type from the email language — "bareboat" (the words "bareboat", security deposit + "payable at base" + no APA/crew gratuity), "daily" ("day charter", "per day"), "weekly" (crewed weekly with APA / crew gratuity / MYBA language), or "custom" if unclear. The broker confirms it.
- suggested_terms: {"included":[...],"not_included":[...],"payment":"...","skipper":"...","cancellation":"..."} from what the email states (empty where not stated). For bareboat note VAT as INCLUDED in the price, never as a separate extra. The broker edits/clears these.

CONFIDENTIALITY: never include the source agency/broker company name, person names, emails, phone numbers, or broker URLs anywhere. Strip them from every yacht. NEVER surface commission / price-to-agency to any client-facing field — it lives ONLY in each yacht's commission_internal.

OUTPUT: a SINGLE JSON object, no markdown fences, exactly:
{"yachts":[{"vessel_name":{"value":null,"confidence":"low","snippet":""},"vessel_type":{...},"spec_line":{...},"pricing":{"currency":{...},"charter_fee":{...},"apa_pct":{...},"apa_amount":{...},"vat_pct":{...},"vat_amount":{...},"extras_text":{...},"divide_by":{...},"all_inclusive_total":{...},"discount_pct":{...},"list_price":{...},"commission_internal":{"value":null,"confidence":"low","snippet":""}},"extras":{"payable_at_base":[],"security_deposit":"","free_onboard":[]},"seasonal_rates":[],"dates":{"from":{...},"to":{...}},"embarkation":{"value":null,"confidence":"low","snippet":""},"disembarkation":{"value":null,"confidence":"low","snippet":""},"content":{"highlights":[],"accommodation":[],"water_toys":[],"tech_specs":[],"crew_line":"","distinctions":[],"testimonials":[]},"suggested_mode":"breakdown","flags":[],"notes":""}],"suggested_charter_type":"weekly","suggested_terms":{"included":[],"not_included":[],"payment":"","skipper":"","cancellation":""}}
If only one yacht is offered, return an array with one element. NEVER do math.`;

// Numeric/array coercion + defaults for one extracted yacht. Mirrors the
// single-yacht tail of extractSupplier. Only parses single tokens (no math).
function coerceYacht(y: Extraction): Extraction {
  if (!y.pricing) y.pricing = {} as ExtractedPricing;
  if (!Array.isArray(y.flags)) y.flags = [];
  if (!Array.isArray(y.seasonal_rates)) y.seasonal_rates = [];
  if (!y.content || typeof y.content !== "object") {
    y.content = { highlights: [], accommodation: [], water_toys: [], tech_specs: [], crew_line: "" };
  }
  y.content.accommodation = cabinPairs(y.content.accommodation);
  y.extracted_at = new Date().toISOString();
  const numericFields: (keyof ExtractedPricing)[] = [
    "charter_fee", "apa_pct", "apa_amount", "vat_pct", "vat_amount", "divide_by", "all_inclusive_total",
    "discount_pct", "list_price",
  ];
  for (const k of numericFields) {
    const f = y.pricing[k] as Field<number> | undefined;
    if (f) f.value = toNum(f.value);
  }
  enforceGrossCharterFee(y.pricing);
  // Always a number, or not saved at all. The count BEFORE the clean-up still
  // drives the STOP flag: a rate we could not read is a reason to stop, not to pass.
  const quotedRates = y.seasonal_rates.length;
  y.seasonal_rates = pricedSeasonalRates(y.seasonal_rates);
  y.extras = normalizeExtras(y.extras);
  return ensureSeasonalFlag(y, quotedRates);
}

// Validate the auto-detected charter type to the 4 known values; anything else
// (or absent) is dropped so the panel keeps its own default.
function coerceCharterType(v: unknown): SuggestedCharterType | undefined {
  const s = (v ?? "").toString().trim().toLowerCase();
  return s === "weekly" || s === "bareboat" || s === "daily" || s === "custom" ? (s as SuggestedCharterType) : undefined;
}

// Normalise the proposal-level suggested terms (drop empties). undefined when
// nothing usable, so the panel's TermsEditor seeds empty (owner opts in).
function coerceSuggestedTerms(v: unknown): SuggestedTerms | undefined {
  const o = (v && typeof v === "object") ? (v as Record<string, unknown>) : {};
  const arr = (x: unknown) => (Array.isArray(x) ? x.map((s) => (s ?? "").toString().trim()).filter(Boolean).slice(0, 40) : []);
  const str = (x: unknown) => (x ?? "").toString().trim();
  const out: SuggestedTerms = {};
  const inc = arr(o.included); if (inc.length) out.included = inc;
  const ninc = arr(o.not_included); if (ninc.length) out.not_included = ninc;
  const pay = str(o.payment); if (pay) out.payment = pay;
  const skip = str(o.skipper); if (skip) out.skipper = skip;
  const can = str(o.cancellation); if (can) out.cancellation = can;
  return Object.keys(out).length ? out : undefined;
}

// =============================================================
// DETERMINISTIC DUPLICATE-MERGE ("THE DOUBLE") — NOT AI.
// A supplier often quotes the SAME yacht for TWO durations (e.g. 5 nights AND
// 7 nights) with different dates + fees. We want ONE card per yacht showing
// BOTH options. After extractSupplierYachts parses the array, we group yachts
// by NORMALISED vessel name; for any name with 2+ entries we keep the FIRST as
// the base (its specs / photo / features) and turn EACH entry's
// (dates + post-discount client fee + discount/list) into a period_options
// entry on that base, then remove the now-merged duplicates. A yacht quoted
// ONCE is untouched (no period_options). Pure code, fully testable; no model.
// =============================================================

// Normalise a vessel name for grouping: lowercase, strip M/Y, MOTOR YACHT, S/Y,
// SAILING YACHT prefixes, drop punctuation, collapse spaces. "" when no name.
function normalizeVesselName(raw?: string | null): string {
  let s = (raw ?? "").toString().toLowerCase().trim();
  if (!s) return "";
  // Strip leading vessel-type prefixes (with or without slashes / spaces).
  s = s.replace(/^(m\/?y|s\/?y|motor\s+yacht|sailing\s+yacht|catamaran|motor\s+catamaran|sailing\s+catamaran)\b[\s.:-]*/i, "");
  // Drop non-alphanumerics (keep spaces), collapse whitespace.
  s = s.replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  return s;
}

// Parse a date token (ISO "2026-08-31" or human "31 Aug 2026" / "31 August") to
// a UTC Date for night-count + display. null when unparseable.
function parseDateToken(input?: string | null): Date | null {
  const s = (input ?? "").toString().trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const d = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const human = s.match(/^(\d{1,2})\s+([A-Za-z]+)\.?(?:\s+(\d{4}))?/);
  if (human) {
    const mi = MONTH_IDX[human[2].toLowerCase()];
    if (mi !== undefined) {
      const year = human[3] ? Number(human[3]) : new Date().getUTCFullYear();
      const d = new Date(Date.UTC(year, mi, Number(human[1])));
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
}

const MONTHS_3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_IDX: Record<string, number> = (() => {
  const m: Record<string, number> = {};
  const long = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  MONTHS_3.forEach((s, i) => { m[s.toLowerCase()] = i; });
  long.forEach((s, i) => { m[s] = i; });
  m["sept"] = 8;
  return m;
})();

// Nights between two dates = the DATE DIFFERENCE in days (NOT inclusive of both
// endpoints): 31 Aug → 5 Sep = 5, 31 Aug → 7 Sep = 7, 1 Sep → 8 Sep = 7,
// 24 Aug → 31 Aug = 7. parseDateToken pins both to UTC-MIDNIGHT (time stripped),
// so the divide is an exact whole number of days — Math.round only guards a
// stray leap-second / float wobble, never shifts a clean day count. >=1 or null
// when either side is unparseable.
function nightsBetween(from?: string | null, to?: string | null): number | null {
  const a = parseDateToken(from), b = parseDateToken(to);
  if (!a || !b) return null;
  const n = Math.round((b.getTime() - a.getTime()) / 86400000);
  return n > 0 ? n : null;
}

// Display one date as "31 Aug 2026" (year dropped only when absent in source).
function fmtDay(d: Date, withYear: boolean): string {
  const day = String(d.getUTCDate());
  const mon = MONTHS_3[d.getUTCMonth()];
  return withYear ? `${day} ${mon} ${d.getUTCFullYear()}` : `${day} ${mon}`;
}

// "31 Aug – 5 Sep 2026" — share the year on the right; if same month, keep both
// month names (clearer for clients). Falls back to the raw tokens when unparseable.
function fmtDateRange(from?: string | null, to?: string | null): string {
  const a = parseDateToken(from), b = parseDateToken(to);
  if (a && b) {
    const left = `${String(a.getUTCDate())} ${MONTHS_3[a.getUTCMonth()]}`;
    const right = fmtDay(b, true);
    return `${left} – ${right}`;
  }
  // Unparseable: present whatever literal tokens exist.
  const fa = (from ?? "").toString().trim();
  const fb = (to ?? "").toString().trim();
  if (fa && fb) return `${fa} – ${fb}`;
  return fa || fb || "";
}

// The CLIENT (post-discount) fee for one extracted yacht entry, as a NUMBER.
// Mirrors computePricing's discount math (net = gross × (1 − disc%)), using the
// gross that enforceGrossCharterFee already normalised charter_fee to. null when
// no usable fee is present (the option still renders off its label). This numeric
// figure seeds the per-period breakdown the broker computes with their APA/VAT %.
function clientFeeNum(p: ExtractedPricing): number | null {
  const fee = p?.charter_fee?.value;
  if (typeof fee !== "number" || !(fee > 0)) {
    const allIn = p?.all_inclusive_total?.value;
    return typeof allIn === "number" && allIn > 0 ? allIn : null;
  }
  const disc = p?.discount_pct?.value;
  return (typeof disc === "number" && disc > 0 && disc < 100) ? fee * (1 - disc / 100) : fee;
}

// The CLIENT (post-discount) fee for one extracted yacht entry, as a money
// string. Thin formatter over clientFeeNum. Returns "" when no fee is present.
function clientFeeDisp(p: ExtractedPricing): string {
  const n = clientFeeNum(p);
  return n !== null ? fmtEur(n) : "";
}

// The muted "8% offer, from € 24,000" sub-line when a discount applies and a
// list/gross figure is known. "" when no discount. Uses the gross charter_fee
// (enforceGrossCharterFee set it to the list) as the "from" anchor.
function periodNote(p: ExtractedPricing): string {
  const disc = p?.discount_pct?.value;
  if (typeof disc !== "number" || !(disc > 0) || disc >= 100) return "";
  const gross = (typeof p?.list_price?.value === "number" && p.list_price.value > 0)
    ? p.list_price.value
    : (typeof p?.charter_fee?.value === "number" ? p.charter_fee.value : null);
  const pctTxt = Math.abs(disc - Math.trunc(disc)) < 1e-9 ? `${Math.trunc(disc)}%` : `${disc}%`;
  return gross ? `${pctTxt} offer, from ${fmtEur(gross)}` : `${pctTxt} offer`;
}

// Build ONE period option from a yacht entry. label = night count when both
// dates parse ("5 nights"); else "Option N". dates = formatted range. fee =
// post-discount client fee. note = discount line (if any). Robust: an entry
// with unparseable dates still yields an option (label/fee preserved).
function periodOptionFromEntry(y: Extraction, ordinal: number): PeriodOption {
  const from = y.dates?.from?.value;
  const to = y.dates?.to?.value;
  const nights = nightsBetween(from, to);
  const label = nights !== null ? `${nights} night${nights === 1 ? "" : "s"}` : `Option ${ordinal}`;
  const dates = fmtDateRange(from, to);
  const feeNum = clientFeeNum(y.pricing);
  const fee_disp = clientFeeDisp(y.pricing);
  const note = periodNote(y.pricing);
  const opt: PeriodOption = { label, fee_disp };
  // Numeric client fee seeds the per-period breakdown (broker fills APA/VAT %).
  if (feeNum !== null) opt.fee = feeNum;
  if (dates) opt.dates = dates;
  // Carry APA/VAT percentages ONLY when the email explicitly stated them (rare —
  // usually left blank for the broker to fill on the review screen).
  const apaPct = y.pricing?.apa_pct?.value;
  if (typeof apaPct === "number" && apaPct > 0) opt.apa_pct = apaPct;
  const vatPct = y.pricing?.vat_pct?.value;
  if (typeof vatPct === "number" && vatPct > 0) opt.vat_pct = vatPct;
  if (note) opt.note = note;
  return opt;
}

// Group the extracted yachts by normalised name; merge any 2+ same-name entries
// into the FIRST as the base, carrying each entry's duration into period_options
// and dropping the merged duplicates. Yachts with a blank/unique name pass
// through untouched (no period_options). Preserves the first-seen order.
export function mergeDuplicateYachts(yachts: Extraction[]): Extraction[] {
  const order: string[] = [];
  const groups = new Map<string, Extraction[]>();
  for (const y of yachts) {
    const key = normalizeVesselName(y.vessel_name?.value);
    // Yachts with no resolvable name can't be safely grouped — keep each on its
    // own bucket (unique key) so they are never merged together.
    const bucket = key || `__unnamed_${order.length}_${groups.size}`;
    if (!groups.has(bucket)) { groups.set(bucket, []); order.push(bucket); }
    groups.get(bucket)!.push(y);
  }
  const out: Extraction[] = [];
  for (const bucket of order) {
    const entries = groups.get(bucket)!;
    if (entries.length < 2) { out.push(entries[0]); continue; }
    // MERGE: first entry is the base (its specs / content / type survive).
    const base = entries[0];
    base.period_options = entries.map((y, i) => periodOptionFromEntry(y, i + 1));
    // The base's single charter_fee is now superseded by the period table — the
    // money box renders periods INSTEAD. (We leave the pricing block intact for
    // the broker's reference; the template ignores it when period_options exist.)
    out.push(base);
  }
  return out;
}

// Thrown when the model ran out of output tokens mid-JSON — the signal to
// auto-chunk the supplier text and extract in pieces (never George's job).
class ExtractionCutOffError extends Error {}

type MultiPass = {
  yachts: Extraction[];
  suggested_charter_type?: CombinedExtraction["suggested_charter_type"];
  suggested_terms?: CombinedExtraction["suggested_terms"];
};

/** One extraction pass over one piece of supplier text. Throws
 *  ExtractionCutOffError when the JSON was truncated by the token cap. */
async function extractYachtsOnce(text: string, brief?: string, onlyNames?: string[], expectNames?: string[]): Promise<MultiPass> {
  const picked = (onlyNames ?? []).map((n) => n.trim()).filter(Boolean);
  const expected = (expectNames ?? []).map((n) => n.trim()).filter(Boolean);
  const userMsg = [
    brief ? `Broker brief / context: ${brief}` : "",
    picked.length
      ? `Extract full details for ONLY these yachts and IGNORE every other yacht in the email(s): ${picked.join(" | ")}.`
      : expected.length
        // The count is known before the model runs; telling it removes the
        // "stopped at 16 of 27" failure at the source (the check below catches
        // whatever still slips).
        ? `This text lists ${expected.length} yachts: ${expected.join(" | ")}. Return ALL ${expected.length} as separate objects in "yachts", in this order. Do not stop early and do not skip any.`
        : "",
    picked.length ? "SUPPLIER EMAIL(S):" : "SUPPLIER EMAIL(S) — extract every yacht from this only:",
    "```",
    text,
    "```",
  ]
    .filter(Boolean)
    .join("\n");

  // Generous token budget: a thinking model emitting N yachts of structured
  // JSON (each with pricing + content arrays) truncates if starved. 24000
  // still got cut on long imported threads; 60000 is just under the
  // gemini-2.5-flash 65536 output ceiling (you only pay for tokens actually
  // generated — and the free tier doesn't pay at all).
  const raw = await aiChat(MULTI_SYSTEM, userMsg, { maxTokens: 60000, temperature: 0 });
  let parsed: { yachts?: unknown; suggested_charter_type?: unknown; suggested_terms?: unknown };
  try {
    parsed = parseLooseJson(raw) as { yachts?: unknown; suggested_charter_type?: unknown; suggested_terms?: unknown };
  } catch {
    const looksCut = !raw.trimEnd().endsWith("}");
    if (looksCut) throw new ExtractionCutOffError("truncated JSON");
    throw new Error(
      `Multi-yacht extraction returned non-JSON. Start: ${raw.slice(0, 200)} | End: ${raw.slice(-200)}`,
    );
  }
  const arr = Array.isArray(parsed?.yachts) ? parsed.yachts : [];
  const out: MultiPass = { yachts: arr.map((y) => coerceYacht(y as Extraction)) };
  const sct = coerceCharterType(parsed?.suggested_charter_type);
  if (sct) out.suggested_charter_type = sct;
  const st = coerceSuggestedTerms(parsed?.suggested_terms);
  if (st) out.suggested_terms = st;
  return out;
}

/** Split long supplier text into standalone pieces for per-piece extraction.
 *  Prefers real email boundaries (the Gmail-import block headers); a piece
 *  still over ~15k chars is halved at the nearest blank line. Deterministic,
 *  no AI. Exported for tests. */
export function splitSupplierChunks(text: string): string[] {
  const MAX = 15000;
  const halve = (piece: string): string[] => {
    if (piece.length <= MAX) return [piece];
    const mid = Math.floor(piece.length / 2);
    // nearest paragraph break to the midpoint (fall back: newline, hard cut)
    const before = piece.lastIndexOf("\n\n", mid);
    const after = piece.indexOf("\n\n", mid);
    let cut =
      before > piece.length * 0.2 ? before
      : after !== -1 && after < piece.length * 0.8 ? after
      : piece.lastIndexOf("\n", mid);
    if (cut <= 0 || cut >= piece.length - 1) cut = mid;
    return [...halve(piece.slice(0, cut)), ...halve(piece.slice(cut))];
  };

  // Email boundaries written by the Gmail import ("───── EMAIL [gmail:…]").
  const parts = text
    .split(/(?=───── EMAIL \[gmail:)/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const chunks: string[] = [];
  for (const p of parts) {
    for (const piece of halve(p)) {
      const t = piece.trim();
      if (!t) continue;
      // Tiny fragments (a stray header line) ride along with the previous chunk.
      if (t.length < 200 && chunks.length) chunks[chunks.length - 1] += `\n\n${t}`;
      else chunks.push(t);
    }
  }
  return chunks.length ? chunks : [text];
}


// =============================================================
// DETERMINISTIC ENRICHMENT (2026-09-09). Runs AFTER the AI, on each yacht's
// own block of the email, and only ever FILLS what the model left null or
// FLAGS what it cannot decide. It never overwrites a stated figure and never
// invents one: every value it sets carries the exact line it came from.
// =============================================================

function pushFlag(y: Extraction, code: ExtractionFlag["code"], message: string): void {
  if (!Array.isArray(y.flags)) y.flags = [];
  if (!y.flags.some((f) => f.code === code)) y.flags.push({ code, message });
}
function dropFlags(y: Extraction, ...codes: ExtractionFlag["code"][]): void {
  if (!Array.isArray(y.flags)) return;
  y.flags = y.flags.filter((f) => !codes.includes(f.code as ExtractionFlag["code"]));
}
function isBlank(v: unknown): boolean { return v === null || v === undefined || v === ""; }

/** Pair each extracted yacht with its header block. Exact key first; then a
 *  prefix match for a model the AI glued onto the name ("ASTORIA FP Samana 59"),
 *  taken only against blocks nobody else claimed, so ADARA can never steal
 *  ADARA NEXT's block. */
function matchYachtsToBlocks(yachts: Extraction[], blocks: YachtBlock[]): Map<Extraction, YachtBlock | null> {
  const out = new Map<Extraction, YachtBlock | null>();
  const taken = new Set<string>();
  const keyOf = (y: Extraction) => yachtKey(y.vessel_name?.value);
  for (const y of yachts) {
    const k = keyOf(y);
    const b = k ? blocks.find((x) => x.key === k && !taken.has(x.key)) : undefined;
    if (b) { out.set(y, b); taken.add(b.key); } else out.set(y, null);
  }
  for (const y of yachts) {
    if (out.get(y)) continue;
    const k = keyOf(y);
    if (k.length < 4) continue;
    const cands = blocks.filter((x) => !taken.has(x.key) && x.key.length >= 4 && (k.startsWith(x.key) || x.key.startsWith(k)));
    if (cands.length === 1) { out.set(y, cands[0]); taken.add(cands[0].key); }
  }
  return out;
}

function enrichYachtFromBlock(y: Extraction, block: YachtBlock | null, ctx?: ExtractContext): Extraction {
  const text = block?.text ?? "";
  if (!text.trim()) return y;
  if (!y.pricing) y.pricing = {} as ExtractedPricing;
  const notes: string[] = [];
  const charterYear = ctx?.dates_from && /^\d{4}/.test(String(ctx.dates_from)) ? Number(String(ctx.dates_from).slice(0, 4)) : null;
  const fromTo = ctx?.dates_from && ctx?.dates_to ? `${String(ctx.dates_from).slice(0, 10)} to ${String(ctx.dates_to).slice(0, 10)}` : "";

  // ---- season table -> structured rates; pick the tier from the charter dates
  const parsed = parseSeasonRates(text);
  if (parsed.length) {
    y.rates = parsed.map((r) => ({ season: r.season, label: r.label, months: r.months, weekly: r.weekly, snippet: r.snippet }));
    // The chips must offer every rate the supplier wrote: when the model brought
    // back fewer than two and the text holds more, the text wins.
    if (!Array.isArray(y.seasonal_rates) || y.seasonal_rates.length < Math.min(parsed.length, 2)) {
      y.seasonal_rates = parsed.map((r) => ({ label: r.label, fee: r.weekly, snippet: r.snippet }));
    }
    if (isBlank(y.pricing.charter_fee?.value)) {
      if (parsed.length === 1 && !parsed[0].unclear) {
        y.pricing.charter_fee = { value: parsed[0].weekly, confidence: "medium", snippet: parsed[0].snippet };
        dropFlags(y, "NO_PRICE_FOUND");
        notes.push(`Weekly rate read from the supplier line "${parsed[0].snippet}".`);
      } else {
        const sel = selectRateForDates(parsed, ctx?.dates_from, ctx?.dates_to);
        if (sel.kind === "single") {
          y.pricing.charter_fee = { value: sel.rate.weekly, confidence: "medium", snippet: sel.rate.snippet };
          dropFlags(y, "NO_PRICE_FOUND", "MULTIPLE_SEASONAL_RATES");
          notes.push(`Rate taken from the supplier's season table: ${sel.rate.label}${sel.rate.months.length ? ` (${monthsLabel(sel.rate.months)})` : ""} covers all ${sel.nights} nights ${fromTo}.`);
        } else if (sel.kind === "split") {
          y.pricing.charter_fee = { value: sel.total, confidence: "low", snippet: sel.segments.map((g) => g.rate.snippet).join(" | ") };
          dropFlags(y, "NO_PRICE_FOUND", "MULTIPLE_SEASONAL_RATES");
          const parts = sel.segments.map((g) => `${g.nights} night${g.nights === 1 ? "" : "s"} ${g.rate.label} at ${fmtEur(g.rate.weekly)}/week`).join(" + ");
          pushFlag(y, "SPLIT_SEASON_CALCULATED",
            `Calculated, not quoted: the charter ${fromTo} spans two seasons. ${parts} = ${fmtEur(sel.total)} (each weekly rate / 7 x its nights, APA and VAT then apply on the total). Get the supplier's written confirmation of this figure before generating.`);
        }
        // "none": leave the fee empty; ensureSeasonalFlag keeps the STOP flag so
        // the broker picks - the code never assumes a calendar the email did not state.
      }
    }
  }

  // ---- rate year. Only a season TABLE is a rate card that can belong to another
  // year; a fee "for the above period" is, by definition, for the stated dates.
  if (parsed.length) {
    const ry = parseRateYear(text);
    y.rate_year = ry ?? new Date().getUTCFullYear();
    if (charterYear) {
      y.rate_year_confirmed = y.rate_year === charterYear;
      if (!y.rate_year_confirmed) {
        pushFlag(y, "RATE_YEAR_UNCONFIRMED",
          `${ry ? `The supplier states RATES ${ry}` : `No rate year stated, so these read as ${y.rate_year} rates`}; the charter is in ${charterYear}. Unconfirmed for the charter year - confirm ${charterYear} rates with the supplier.`);
      }
    }
  }

  // ---- APA / VAT (scalar, or VAT that depends on the area)
  const av = parseApaVat(text);
  if (isBlank(y.pricing.apa_pct?.value) && av.apa_pct !== null) {
    y.pricing.apa_pct = { value: av.apa_pct, confidence: "medium", snippet: av.apa_snippet };
    dropFlags(y, "MISSING_APA");
  }
  if (av.vat_by_area.length >= 2) {
    y.vat_by_area = av.vat_by_area;
    // Two VATs under a condition are NOT one stated figure. When the model
    // still put a single number in vat_pct it simply took one of the two (it
    // took the first, 7,8%, for a Cyclades charter), so a scalar that equals one
    // of the conditional values is superseded by the resolution below. A VAT
    // stated elsewhere with a different value is left alone.
    const current = y.pricing.vat_pct?.value;
    const cameFromThisLine = current !== null && current !== undefined && av.vat_by_area.some((v) => v.pct === Number(current));
    if (isBlank(current) || cameFromThisLine) {
      const pick = pickVatForArea(av.vat_by_area, ctx?.area);
      if (pick) {
        y.pricing.vat_pct = { value: pick.pct, confidence: "medium", snippet: `${pick.snippet} (applied: ${pick.area}, request area "${ctx?.area ?? ""}")` };
        dropFlags(y, "MISSING_VAT", "VAT_DEPENDS_ON_AREA");
      } else {
        y.pricing.vat_pct = { value: null, confidence: "low", snippet: av.vat_by_area[0].snippet };
        pushFlag(y, "VAT_DEPENDS_ON_AREA",
          `VAT depends on the cruising area: ${av.vat_by_area.map((v) => `${v.pct}% ${v.area}`).join("; ")}. Set the VAT % for this charter's area before generating.`);
      }
    }
  } else if (isBlank(y.pricing.vat_pct?.value) && av.vat_pct !== null) {
    y.pricing.vat_pct = { value: av.vat_pct, confidence: "medium", snippet: av.vat_snippet };
    dropFlags(y, "MISSING_VAT");
  }

  // ---- type prefix vs model
  if (block) {
    const tc = detectTypeConflict(block.prefix ?? y.vessel_type?.value, `${block.header} ${y.spec_line?.value ?? ""}`);
    if (tc) {
      y.type_conflict = tc;
      y.vessel_type = { value: null, confidence: "low", snippet: block.header };
      pushFlag(y, "TYPE_CONFLICT", `Type conflict: ${tc.reason} ("${block.header.slice(0, 100)}"). Verify with the supplier. No type is printed for this yacht until you set it.`);
    }
  }

  if (notes.length) y.notes = [y.notes, ...notes].filter((x) => x && String(x).trim()).join(" ");
  return ensureSeasonalFlag(y, parsed.length);
}

/** Enrich every yacht from its own block. Blocks come from the headers AND
 *  from the yachts' own names anchored in the text, so an email with no M/Y
 *  prefixes still yields one block per yacht. Safe with none (no-op). */
function enrichAll(yachts: Extraction[], raw: string, ctx?: ExtractContext, baseBlocks?: YachtBlock[]): void {
  const blocks = anchorBlocks(raw, yachts.map((y) => y.vessel_name?.value ?? ""), baseBlocks ?? detectYachtBlocks(raw));
  if (!blocks.length) return;
  const pairs = matchYachtsToBlocks(yachts, blocks);
  for (const y of yachts) enrichYachtFromBlock(y, pairs.get(y) ?? null, ctx);
}

// Pieces run together, but not ALL at once: a 45-yacht fleet is twelve
// pieces, and twelve simultaneous calls trip the model's per-minute limit,
// which then costs a retry each. Five in flight keeps the wall time at a few
// pieces' worth and stays under the limit; anything larger simply queues.
const PIECE_CONCURRENCY = 5;
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function extractSupplierYachts(
  supplierRaw: string,
  brief?: string,
  ctx?: ExtractContext,
): Promise<CombinedExtraction> {
  // Count first. A fleet email's yacht headers are countable by code, and that
  // count is what the model is held to. No headers -> the old flow, unchanged.
  // Two counters, joined: the "M/Y NAME" headers (pure code) and the model's
  // title scan (names only, a tiny output that does not get cut). The scan
  // makes the count independent of how the supplier writes the line; each
  // name then anchors its own slice of the email. Live lesson: 9 headers
  // recognised out of 31 yachts, one of them the word "or".
  // Prefixed headers, then every "N guests | N cabins" line (prefix or not),
  // then the model's scan. Three counters, one list.
  const headerBlocks = anchorBlocks(supplierRaw, detectHeaderLikeNames(supplierRaw), detectYachtBlocks(supplierRaw));
  let scanNames: string[] = [];
  try {
    scanNames = (await scanSupplierYachts(supplierRaw)).map((y) => y.name);
  } catch (e) {
    console.warn("[helm/extract] title scan failed, counting headers only:", (e as Error).message);
  }
  const blocks = anchorBlocks(supplierRaw, scanNames, headerBlocks);
  const detectedNames = blocks.map((b) => b.name);
  const passes: MultiPass[] = [];

  const cutOffMsg = (after: string) =>
    `Multi-yacht extraction was cut off ${after}. Trim obvious noise (long quoted history, signatures) from the Supplier email(s) in Edit and press Extract again.`;

  // One piece -> one or two passes. Falls back to halving at a blank line
  // when a single piece is still too big for one output.
  // A transient model error (rate limit, overloaded) on ONE piece must not
  // sink the whole extract: wait a moment and try that piece once more.
  const transient = (e: unknown) => /\b(429|503|rate.?limit|quota|overloaded|resource.?exhausted|unavailable)\b/i.test((e as Error)?.message ?? "");
  const oncePatiently = async (text: string, only?: string[], expect?: string[]): Promise<MultiPass> => {
    try { return await extractYachtsOnce(text, brief, only, expect); }
    catch (e) {
      if (!transient(e)) throw e;
      await new Promise((r) => setTimeout(r, 8000));
      return extractYachtsOnce(text, brief, only, expect);
    }
  };
  const runPiece = async (piece: { text: string; names: string[] }): Promise<MultiPass[]> => {
    try {
      return [await oncePatiently(piece.text, undefined, piece.names)];
    } catch (e) {
      if (!(e instanceof ExtractionCutOffError)) throw e;
      const halves = splitSupplierChunks(piece.text);
      if (halves.length < 2) throw new Error(cutOffMsg("even after splitting the supplier text automatically"));
      const out: MultiPass[] = [];
      for (const h of halves) {
        try { out.push(await extractYachtsOnce(h, brief)); }
        catch (he) { if (he instanceof ExtractionCutOffError) throw new Error(cutOffMsg("even after splitting the supplier text automatically")); throw he; }
      }
      return out;
    }
  };
  // The pieces are independent, so they run TOGETHER. Run one after another,
  // the 27-yacht fleet email (four pieces plus the continuation) took ~160s on
  // the fixture and the real request, brochures included, went past the
  // platform's 300s ceiling: "Task timed out after 300 seconds", 504, and the
  // browser saw a plain-text error instead of JSON. In parallel the wall time
  // is roughly one piece's worth. Output order does not matter: the yachts are
  // sorted later by price, and reconciliation matches by name.
  const runPieces = async (pieces: { text: string; names: string[] }[]) => {
    const results = await mapLimit(pieces, PIECE_CONCURRENCY, runPiece);
    for (const r of results) passes.push(...r);
  };

  if (blocks.length > 4 || supplierRaw.length > 15000) {
    // A long fleet never goes through one giant pass: FOUR yachts per piece,
    // each piece told exactly which yachts it holds, all pieces at once. (The
    // 27-yacht email that came back as 16 was one pass of valid JSON that
    // simply stopped early; eight per piece then ran ~100s a piece, too close
    // to the 300s ceiling once brochures ride along.)
    await runPieces(blocks.length ? chunkBlocks(supplierRaw, blocks, 4) : splitSupplierChunks(supplierRaw).map((t) => ({ text: t, names: [] })));
  } else {
    try {
      passes.push(await extractYachtsOnce(supplierRaw, brief, undefined, detectedNames));
    } catch (e) {
      if (!(e instanceof ExtractionCutOffError)) throw e;
      const chunks = splitSupplierChunks(supplierRaw);
      if (chunks.length < 2) throw new Error(cutOffMsg("and the supplier text has no natural split point"));
      await runPieces(chunks.map((t) => ({ text: t, names: [] })));
    }
  }

  let allYachts = passes.flatMap((p) => p.yachts);

  // CONTINUATION: whatever the model left out is asked for BY NAME, from its
  // own block only (small input, small output), before anyone sees a count.
  if (blocks.length) {
    const pairs = matchYachtsToBlocks(allYachts, blocks);
    const have = new Set([...pairs.values()].filter(Boolean).map((b) => (b as YachtBlock).key));
    const missing = blocks.filter((b) => !have.has(b.key));
    const groups: YachtBlock[][] = [];
    for (let i = 0; i < missing.length; i += 4) groups.push(missing.slice(i, i + 4));
    // Same reason as above: independent groups, so together.
    const results = await mapLimit(groups, PIECE_CONCURRENCY, async (group) => {
      try {
        return await oncePatiently(group.map((b) => b.text).join("\n\n"), group.map((b) => b.name), group.map((b) => b.name));
      } catch (e) {
        console.warn("[helm/extract] continuation pass failed:", (e as Error).message);
        return null;
      }
    });
    for (const r of results) if (r) passes.push(r);
    allYachts = passes.flatMap((p) => p.yachts);
  }

  if (!allYachts.length) throw new Error("Multi-yacht extraction found no yachts in the supplier email.");
  // DETERMINISTIC post-process (NOT AI): collapse the SAME yacht quoted for 2+
  // durations into ONE base yacht carrying both as period_options ("the double").
  // Runs across ALL chunks, so a yacht split over two pieces still merges.
  const yachts = mergeDuplicateYachts(allYachts);

  // Season tables, rate year, APA/VAT, conditional VAT, type conflicts - read
  // by code from each yacht's own block. Fills blanks, flags doubts, never overwrites.
  enrichAll(yachts, supplierRaw, ctx, blocks);

  const out: CombinedExtraction = { yachts };
  if (blocks.length) {
    // The count check. Whatever is still missing is named, never hidden.
    const pairs = matchYachtsToBlocks(yachts, blocks);
    const have = new Set([...pairs.values()].filter(Boolean).map((b) => (b as YachtBlock).key));
    out.reconciliation = {
      detected: blocks.length,
      extracted: yachts.length,
      missing: blocks.filter((b) => !have.has(b.key)).map((b) => b.name),
      detected_names: detectedNames,
      at: new Date().toISOString(),
    };
  }
  const sct = passes.map((p) => p.suggested_charter_type).find(Boolean);
  if (sct) out.suggested_charter_type = sct;
  const st = passes.map((p) => p.suggested_terms).find(Boolean);
  if (st) out.suggested_terms = st;
  return out;
}

// --- Two-phase picker (George 2026-07-18): a supplier emails 12 yachts, he
// wants 6. Phase 1 SCAN lists just the yacht titles (tiny output, never
// truncates even for 26 across two emails); George ticks the ones he wants;
// Phase 2 extracts full detail for ONLY those. No more extracting 26 to hand-
// exclude 20, and no more truncation crash on huge multi-yacht emails.

const SCAN_SYSTEM = `You are given raw yacht central-agency email(s) offering one or more yachts. Your ONLY job is to LIST every distinct yacht offered, so a broker can pick which to include. Do NOT extract prices, APA, dates, toys, awards or any other detail — ONLY a short identifying line.
CONFIDENTIALITY: never include the agency/broker company name, any person name, email, phone or URL.
For EACH distinct yacht return ONLY these two keys:
- "name": the vessel name EXACTLY as written (drop only a M/Y, S/Y, M/S prefix; keep the real boat name).
- "line": a SHORT one-liner, at most ~12 words, built ONLY from what is stated — type, length, year, guests/cabins (e.g. "Motor yacht · 20m · 2020 · 10 guests"). No snippet, no sentences, no marketing, no brochure text.
List each yacht ONCE even if quoted for several periods. NEVER invent a yacht.
OUTPUT: a SINGLE compact JSON object, no markdown fences: {"yachts":[{"name":"","line":""}]}. If none are found, {"yachts":[]}. Keep it short.`;

export type ScannedYacht = { name: string; line: string; snippet: string };

/** Phase 1: list the yacht titles across the supplier email(s) so George can pick.
 *  Names + a short line only (no snippets) — kept tiny so a thinking model with a
 *  big brochure-laden input never truncates the JSON. */
export async function scanSupplierYachts(text: string): Promise<ScannedYacht[]> {
  const userMsg = ["SUPPLIER EMAIL(S) - list every yacht offered:", "```", text, "```"].join("\n");
  // 24000: leave the thinking model plenty of headroom after its reasoning so the
  // name list is never cut off, even on a 40k-char import with a dozen brochures.
  const raw = await aiChat(SCAN_SYSTEM, userMsg, { maxTokens: 24000, temperature: 0 });
  let parsed: { yachts?: unknown };
  try {
    parsed = parseLooseJson(raw) as { yachts?: unknown };
  } catch {
    throw new Error("Could not read the yacht list from this email. Paste it again and press Scan.");
  }
  const arr = Array.isArray(parsed?.yachts) ? parsed.yachts : [];
  const seen = new Set<string>();
  const out: ScannedYacht[] = [];
  for (const y of arr) {
    const o = (y ?? {}) as Record<string, unknown>;
    const name = String(o.name ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, line: String(o.line ?? "").trim().slice(0, 140), snippet: "" });
  }
  // Backstop: every header counted in the text is listed, even if the model
  // skipped it - the picker must never hide a yacht the supplier offered.
  for (const b of anchorBlocks(text, detectHeaderLikeNames(text), detectYachtBlocks(text))) {
    if (seen.has(b.key) || [...seen].some((k) => yachtKey(k) === b.key)) continue;
    seen.add(b.key);
    out.push({ name: b.name, line: b.header.replace(/^[\s\-*•·>]*(?:\d{1,2}[.)])?\s*/, "").slice(0, 140), snippet: "" });
  }
  return out;
}

/** Phase 2: full extraction for ONLY the yachts George picked, from that email.
 *  Few yachts -> small output -> never truncates, so no chunking needed. */
export async function extractPickedYachts(
  text: string,
  names: string[],
  brief?: string,
  ctx?: ExtractContext,
): Promise<CombinedExtraction> {
  const picked = names.map((n) => n.trim()).filter(Boolean);
  if (!picked.length) return { yachts: [] };
  // Find each requested yacht's OWN slice of the email (headers, "N guests |
  // N cabins" lines, and the typed names themselves as anchors). The model
  // then reads a few small blocks instead of the whole fleet email: nothing
  // to omit, nothing to time out on. A name that anchors nowhere is asked
  // for from the full text, by name, as before.
  const blocks = anchorBlocks(text, [...detectHeaderLikeNames(text), ...picked], detectYachtBlocks(text));
  const findBlock = (n: string): YachtBlock | undefined => {
    const k = yachtKey(n);
    const exact = blocks.find((b) => b.key === k);
    if (exact) return exact;
    // A typed name that is a prefix of a longer block name ("SEABARIT" for
    // SEABARIT LX) is fine ONLY when the shorter name is not itself a yacht
    // in the email: "ADARA" must never land on ADARA NEXT's block when the
    // email also says ADARA on her own. In that case the name goes to the
    // by-name pass over the full text instead.
    const standsAlone = new RegExp(`(^|[^A-Za-z0-9])${n.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9 ]*(?:NEXT|II|III|IV|V|2|3))`, "i");
    const loose = blocks.filter((b) => k.length >= 4 && (b.key.startsWith(k) || k.startsWith(b.key)));
    if (loose.length === 1 && !(loose[0].key.startsWith(k) && standsAlone.test(text.replace(new RegExp(loose[0].name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "")))) return loose[0];
    return undefined;
  };
  const matched: { name: string; block: YachtBlock }[] = [];
  const unmatched: string[] = [];
  for (const n of picked) { const b = findBlock(n); if (b) matched.push({ name: n, block: b }); else unmatched.push(n); }
  const passes: MultiPass[] = [];
  if (matched.length) {
    // FOUR yachts per call, a few calls in flight: the same recipe as the
    // full extract. One call with eleven (or forty) blocks is exactly the
    // long input the model trims silently.
    const groups: { name: string; block: YachtBlock }[][] = [];
    for (let i = 0; i < matched.length; i += 4) groups.push(matched.slice(i, i + 4));
    const results = await mapLimit(groups, PIECE_CONCURRENCY, (group) =>
      extractYachtsOnce(group.map((m) => m.block.text).join("\n\n"), brief, group.map((m) => m.block.name), group.map((m) => m.block.name)));
    passes.push(...results);
  }
  if (unmatched.length) {
    passes.push(await extractYachtsOnce(text, brief, unmatched));
  }
  let yachts = mergeDuplicateYachts(passes.flatMap((p) => p.yachts));
  // Second chance, by name, for anything a group left out - from its own
  // block only, so the retry is small and cannot be trimmed.
  {
    const haveNow = new Set(yachts.map((y) => yachtKey(y.vessel_name?.value)));
    const left = matched.filter((m) => !haveNow.has(m.block.key));
    if (left.length) {
      try {
        const again = await extractYachtsOnce(left.map((m) => m.block.text).join("\n\n"), brief, left.map((m) => m.block.name), left.map((m) => m.block.name));
        yachts = mergeDuplicateYachts([...yachts, ...again.yachts]);
      } catch (e) { console.warn("[helm/extract] picked second pass failed:", (e as Error).message); }
    }
  }
  enrichAll(yachts, text, ctx, blocks);
  const out: CombinedExtraction = { yachts };
  // Which of the asked-for names actually came back - never silent.
  const have = new Set(yachts.map((y) => yachtKey(y.vessel_name?.value)));
  const got = (n: string) => { const k = yachtKey(n); return have.has(k) || [...have].some((h) => k.length >= 4 && (h.startsWith(k) || k.startsWith(h))); };
  out.reconciliation = {
    detected: picked.length, extracted: yachts.length,
    missing: picked.filter((n) => !got(n)),
    detected_names: picked, at: new Date().toISOString(),
  };
  const sct = passes.map((p) => p.suggested_charter_type).find(Boolean);
  if (sct) out.suggested_charter_type = sct;
  const st = passes.map((p) => p.suggested_terms).find(Boolean);
  if (st) out.suggested_terms = st;
  return out;
}
