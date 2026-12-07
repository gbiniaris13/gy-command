// POST /api/helm/:id/generate — called only AFTER George confirms the
// numbers on the review screen. Deterministic compute -> AI compose copy
// -> build proposal_json -> render PDF -> upload to Supabase Storage ->
// draft the email. Server-side STOP guard (defense in depth): refuses to
// generate if no charter fee and no "plus extras" was confirmed.

import { isHouseEmail } from "@/lib/house-user";
import { cabinPairs, cabinText, DATE_NOTE, datesDiffer, onlyHomePort } from "@/lib/helm/edition-facts";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { getRequest, saveGenerated, saveExtraction } from "@/lib/helm-admin";
import { computePricing, allInNumber, fmtEur, type PricingInput } from "@/lib/helm/pricing";
import { composeSingleNarrative, composeEmail, composeYachtInsideInfo, composeCombinedIntro } from "@/lib/helm/compose";
import { subjectWithRef } from "@/lib/helm/refcode";
import { buildSingleProposal, buildCombinedProposal, formalAddress } from "@/lib/helm/build";
import { buildProposalHtml, type SingleYacht, type CombinedYacht } from "@/lib/helm/proposal-template";
import { renderProposalPdf } from "@/lib/helm/render";
import { uploadProposalPdf } from "@/lib/helm/storage";
import { optimizedUrl } from "@/lib/helm/cloudinary";
import { assertWhiteLabelClean } from "@/lib/helm/whitelabel";
import { getSetting } from "@/lib/google-api";
import { fleetPhotosForNames } from "@/lib/helm/fleet-photo";
import { dossiersForNames, dossierKey } from "@/lib/helm/dossier";

export const runtime = "nodejs";
// Combined mode composes copy for N yachts + the intro letter before rendering,
// so allow more headroom than a single proposal.
export const maxDuration = 120;

// The proposal object carries base64 data-URI images (main/gallery/cover) purely
// so buildProposalHtml can inline them into the PDF. Once the PDF is rendered and
// uploaded, those bytes are dead weight - a full multi-yacht proposal_json ran to
// 20MB+, which bloated the free Supabase row and made the magazine and the detail
// page crawl. The Salon reads photos from combined_media (CDN URLs), text/pricing
// from proposal_json, and NEVER these base64 fields; no route re-renders the PDF
// from the stored json (the PDF is served from Storage). So we strip the base64
// right before saving - the PDF already has it, nothing else needs it.
// (Verified 2026-07-21: only generate/route.ts calls buildProposalHtml; salon.ts
// + /p/[token] use combined_media URLs; cron/helm-followup reads only yacht names.)
function stripBakedImages(proposal: Record<string, unknown>): void {
  delete proposal.images;
  const one = proposal.yacht as Record<string, unknown> | undefined;
  if (one && typeof one === "object") { delete one.images; delete one.gallery; }
  const many = proposal.yachts;
  if (Array.isArray(many)) {
    for (const y of many) {
      if (y && typeof y === "object") { delete (y as Record<string, unknown>).images; delete (y as Record<string, unknown>).gallery; }
    }
  }
}

async function adminEmail(): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const jar = await cookies();
  const supabase = createServerClient(url, key, {
    cookies: { getAll: () => jar.getAll(), setAll: () => {} },
  });
  const { data: { user } } = await supabase.auth.getUser();
  return isHouseEmail(user?.email) ? user!.email! : null;
}

type RequestRow = {
  created_at?: string | null;
  client_title?: string | null;
  client_surname?: string | null;
  client_is_family?: boolean | null;
  brief?: string | null;
  occasion?: string | null;
  area?: string | null;
  party_size?: string | null;
  dates_from?: string | null;
  dates_to?: string | null;
  no_myba?: boolean | null;
  show_ghost_credit?: boolean | null;
  mode?: string | null;
  request_type?: string | null;
  vessel_photos?: { url?: string; source?: string }[] | null;
  brochure_url?: string | null;
  combined_media?: Record<string, { main_url?: string | null; brochure_url?: string | null }> | null;
  // JSON column holding the built yachts + UI metadata (e.g. featured_index for
  // the pinned lead/cover, and the per-request white_label override). Read at
  // the use site; declared here so the property access type-checks.
  extraction?: Record<string, unknown> | null;
};

// One yacht as posted by the combined review UI (confirmed numbers + facts).
type CombinedInputYacht = {
  /** Original card index in the review panel — keys this yacht's photos/brochure
   *  in combined_media. Needed because excluded yachts are filtered out client-
   *  side, which would otherwise shift positions and mismatch the media. */
  media_index?: number;
  /** GEORGE'S OWN Inside Info for this yacht (2026-07-15). When present it is
   *  rendered VERBATIM (em dashes normalised, clamped to the 240-char page
   *  budget) and the AI text is discarded for this yacht. */
  manual_note?: string;
  /** GEORGE'S OWN tier eyebrow ("Our Recommendation", "The Considered Value",
   *  ...). Empty/absent => the automatic price-tercile label. Set here it wins
   *  over both the automatic label AND the cover pin's default. */
  tier_label?: string;
  vessel?: { name?: string; type?: string; spec_line?: string; embarkation?: string; disembarkation?: string; date_from?: string; date_to?: string };
  pricing?: {
    mode?: PricingInput["mode"];
    currency?: string;
    charter_fee?: number | null;
    apa_pct?: number | null;
    apa_amount?: number | null;
    vat_pct?: number | null;
    vat_amount?: number | null;
    extras_text?: string | null;
    all_inclusive_total?: number | null;
    discount_pct?: number | null;
    relocation_fee?: number | null;
    relocation_note?: string | null;
    all_in_override?: number | null;
    half_day_rate?: number | null;
    full_day_rate?: number | null;
    half_day_label?: string | null;
    full_day_label?: string | null;
  };
  content?: {
    highlights?: string[];
    accommodation?: [string, string][];
    water_toys?: string[];
    tech_specs?: [string, string][];
    crew_line?: string;
    /** Awards / press mentions verbatim (no crew names) — Salon protagonist. */
    distinctions?: string[];
    /** Guest-review quotes verbatim — Salon pull-quotes. */
    testimonials?: string[];
  };
  /** PER-YACHT bareboat extras (money-box only). Optional + additive; absent =>
   *  nothing renders (weekly/crewed unchanged). NEVER includes commission. */
  payable_at_base?: { label?: string; amount?: string }[];
  security_deposit?: string | null;
  free_onboard?: string[];
  /** "THE DOUBLE": same yacht quoted across 2+ durations. Optional + additive;
   *  absent => the single-pricing money box renders as before. CLIENT-facing
   *  fees only — NEVER commission. `fee`/`apa_pct`/`vat_pct` are the broker's
   *  numeric figures that drive the computed per-period breakdown; when none are
   *  set the simple label·dates·fee display renders (fee_disp). */
  period_options?: {
    label?: string;
    dates?: string;
    fee?: number | null;
    fee_disp?: string;
    apa_pct?: number | null;
    vat_pct?: number | null;
    note?: string;
  }[];
};

// Assemble the per-yacht voyage line for the proposal: embark/disembark ports +
// charter dates, e.g. "Athens -> Mykonos · 25 June - 3 July". undefined when
// nothing is set (so the line is omitted and existing proposals are unchanged).
function voyageLine(embark?: string, disembark?: string, from?: string, to?: string): string | undefined {
  const em = (embark || "").trim(), di = (disembark || "").trim();
  const fr = (from || "").trim(), t2 = (to || "").trim();
  const parts: string[] = [];
  if (em || di) parts.push(`${em || "?"} → ${di || "?"}`);
  if (fr || t2) parts.push([fr, t2].filter(Boolean).join(" - "));
  return parts.length ? parts.join(" · ") : undefined;
}

// Build just the month/year for the combined cover "period" line (area + guests
// are shown separately on that template).
function monthYearLine(r: RequestRow): string {
  if (!r.dates_from) return "";
  const d = new Date(r.dates_from + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).toUpperCase();
}

// Fetch a (Cloudinary-optimized) image URL and inline it as a base64 data
// URI so the PDF render is self-contained + reliable (no network at render).
// Parse the pixel dimensions straight from the image bytes (JPEG SOF /
// PNG IHDR / WebP VP8x / GIF header). No library, no cost - just enough to
// know the aspect ratio so portrait photos are letterboxed instead of
// cropped to a mast (George, 2026-07-15).
function imageAspect(buf: Buffer): number | null {
  try {
    // PNG: IHDR at fixed offset
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
      return h > 0 ? w / h : null;
    }
    // GIF
    if (buf.length > 10 && buf[0] === 0x47 && buf[1] === 0x49) {
      const w = buf.readUInt16LE(6), h = buf.readUInt16LE(8);
      return h > 0 ? w / h : null;
    }
    // WebP (VP8X / VP8 / VP8L)
    if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const fmt = buf.toString("ascii", 12, 16);
      if (fmt === "VP8X") {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return h > 0 ? w / h : null;
      }
      if (fmt === "VP8 ") {
        const w = buf.readUInt16LE(26) & 0x3fff, h = buf.readUInt16LE(28) & 0x3fff;
        return h > 0 ? w / h : null;
      }
    }
    // JPEG: walk segments to SOF0/1/2
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const h = buf.readUInt16BE(off + 5), w = buf.readUInt16BE(off + 7);
          return h > 0 ? w / h : null;
        }
        const len = buf.readUInt16BE(off + 2);
        if (len < 2) break;
        off += 2 + len;
      }
    }
  } catch { /* fall through */ }
  return null;
}

// Every photo is inlined as base64, so the PDF weighs roughly the sum of its
// images. optimizedUrl() only transforms CLOUDINARY urls - a supplier link, a
// Sanity fleet photo or one of our own Supabase files came through at FULL
// resolution, and a shortlist with many yachts then produced a PDF too large
// for Storage ("The object exceeded the maximum allowed size" - George, live
// travel-advisor request). So every image is normalised HERE, whatever its
// source: capped at PDF_IMG_MAX_PX on the long edge and re-encoded as quality
// 82 progressive JPEG.
//
// Quality is NOT sacrificed: a full-bleed photo is ~180mm wide, so 1600px is
// ~225 dpi (well above the 150 dpi that reads as crisp in print, and the render
// itself rasterises at deviceScaleFactor 2). Typical saving is 5-10x.
// Fail-open: if sharp cannot read the buffer we embed the original bytes, so
// behaviour is never worse than before.
const PDF_IMG_MAX_PX = 1600;
const PDF_IMG_QUALITY = 82;

// How hard to squeeze each photo, chosen from how many yachts share the file.
// Measured on the live nine-yacht proposal: at 1600/82 the lambda's chromium
// produced a 37.8MB PDF from 7.5MB of photos, which then had to be rendered a
// SECOND time to become sendable - and the wait was long enough that George's
// browser gave up on the request ("Failed to fetch") even though the server
// finished fine. So a long shortlist now starts at the tighter setting that
// the retry proved sufficient (it produced 4.92MB), and one render is enough.
// A short proposal keeps the most generous setting; the retry below stays as
// the safety net for anything unusual.
type ImgBudget = { maxPx: number; quality: number };
function photoBudget(yachtCount: number): ImgBudget {
  if (yachtCount >= 8) return { maxPx: 1100, quality: 70 };
  if (yachtCount >= 4) return { maxPx: 1300, quality: 76 };
  return { maxPx: PDF_IMG_MAX_PX, quality: PDF_IMG_QUALITY };
}

// Diagnostics for the size problem: if sharp is ever unavailable in the lambda
// the resize silently no-ops and the PDF balloons again, which is exactly the
// failure that is hard to see from outside. Counted per request and logged once
// with the finished PDF size.
const imgStats = { in: 0, out: 0, shrunk: 0, failed: 0 };

async function fitForPdf(buf: Buffer, contentType: string, budget: ImgBudget): Promise<{ buf: Buffer; ct: string }> {
  try {
    const sharp = (await import("sharp")).default;
    const img = sharp(buf, { failOn: "none" })
      .rotate() // honour EXIF orientation before we drop the metadata
      .resize({
        width: budget.maxPx,
        height: budget.maxPx,
        fit: "inside",
        withoutEnlargement: true, // never upscale a small photo
      });
    // A transparent PNG (a logo, a cut-out) must NOT become JPEG - JPEG has no
    // alpha, so the transparent area would render as a black box on the navy
    // page. Those stay PNG (still resized, which is where the weight is).
    const hasAlpha = (await sharp(buf, { failOn: "none" }).metadata()).hasAlpha === true;
    const out = hasAlpha
      ? await img.png({ compressionLevel: 9, palette: true }).toBuffer()
      : await img.jpeg({ quality: budget.quality, progressive: true, mozjpeg: true }).toBuffer();
    // Only take the re-encode when it actually helps (an already-tiny image can grow).
    imgStats.in += buf.length;
    if (out.length >= buf.length) { imgStats.out += buf.length; return { buf, ct: contentType }; }
    imgStats.out += out.length; imgStats.shrunk++;
    return { buf: out, ct: hasAlpha ? "image/png" : "image/jpeg" };
  } catch (e) {
    // Never fail the generate over a photo - but make the reason visible, since
    // a silent no-op here is what puts an unsendable PDF in front of George.
    imgStats.failed++; imgStats.in += buf.length; imgStats.out += buf.length;
    console.warn("[helm/generate] image not normalised:", (e as Error).message);
    return { buf, ct: contentType };
  }
}

// A proposal is only useful if it can actually be EMAILED. Gmail refuses to
// deliver over 25MB and attachments are base64 (+37%), so the PDF itself has
// to stay comfortably under ~16MB. Photo weight inside a PDF is decided by
// chromium, not by us, and the lambda's build compresses far less generously
// than a desktop Chrome - so rather than trust one setting, we WEIGH the
// finished PDF and, if it is too heavy, re-render it once with the inlined
// photos squeezed harder. Costs a second render only in the rare heavy case.
const PDF_SOFT_LIMIT = 16 * 1024 * 1024;
const RETRY_IMG_MAX_PX = 1100;
const RETRY_IMG_QUALITY = 70;

/** Re-encode every base64 photo already inlined in the HTML. Works on the
 *  finished document, so it is independent of how the proposal was assembled
 *  (cover, hero, gallery strip - all of them are just data URIs by now). */
async function shrinkInlinedPhotos(html: string): Promise<string> {
  const sharp = (await import("sharp")).default;
  const re = /data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)/g;
  const seen = new Map<string, string>();
  const jobs: Promise<void>[] = [];
  for (const m of html.matchAll(re)) {
    const whole = m[0], b64 = m[2];
    if (seen.has(whole)) continue;
    seen.set(whole, whole); // placeholder keeps identical photos deduped
    jobs.push((async () => {
      try {
        const src = Buffer.from(b64, "base64");
        const meta = await sharp(src, { failOn: "none" }).metadata();
        if (meta.hasAlpha) return; // transparency: leave it alone
        const out = await sharp(src, { failOn: "none" })
          .resize({ width: RETRY_IMG_MAX_PX, height: RETRY_IMG_MAX_PX, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: RETRY_IMG_QUALITY, progressive: true, mozjpeg: true })
          .toBuffer();
        if (out.length < src.length) seen.set(whole, `data:image/jpeg;base64,${out.toString("base64")}`);
      } catch { /* keep the original */ }
    })());
  }
  await Promise.all(jobs);
  let out = html;
  for (const [from, to] of seen) if (from !== to) out = out.split(from).join(to);
  return out;
}

/** Render, and if the result is too heavy to email, render once more with the
 *  photos squeezed. Returns the PDF actually worth uploading. */
async function renderWithinEmailLimit(html: string, kind: string): Promise<Uint8Array> {
  let pdf = await renderProposalPdf(html);
  logPdfSize(kind, pdf.byteLength);
  if (pdf.byteLength > PDF_SOFT_LIMIT) {
    console.warn(`[helm/generate] ${kind} pdf over the email limit - re-rendering with tighter photos`);
    try {
      const lighter = await shrinkInlinedPhotos(html);
      const retry = await renderProposalPdf(lighter);
      logPdfSize(`${kind} (retry)`, retry.byteLength);
      if (retry.byteLength < pdf.byteLength) pdf = retry;
    } catch (e) {
      console.warn("[helm/generate] retry render failed, keeping the first:", (e as Error).message);
    }
  }
  return pdf;
}

/** One line per generate: how much the photos weighed before/after and how big
 *  the finished PDF is, so an oversize proposal is diagnosable from the logs
 *  alone (Gmail refuses to DELIVER over 25MB, base64 included). */
function logPdfSize(kind: string, pdfBytes: number): void {
  const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
  console.log(
    `[helm/generate] ${kind} pdf=${mb(pdfBytes)}MB (on the wire ~${mb(pdfBytes * 1.37)}MB) ` +
    `images ${mb(imgStats.in)}MB->${mb(imgStats.out)}MB shrunk=${imgStats.shrunk} failed=${imgStats.failed}`,
  );
}

// Fetch an image and return BOTH the data URI and its aspect ratio, so the
// template can choose letterbox-over-blur for portrait shots. Same fetch,
// zero extra cost. Aspect is read from the ORIGINAL bytes (resizing preserves
// the ratio, so the letterbox decision is unchanged).
async function toDataUriWithAspect(url: string, budget: ImgBudget = photoBudget(1)): Promise<{ uri: string; aspect: number | null } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const ct0 = res.headers.get("content-type") || "image/jpeg";
    const raw = Buffer.from(await res.arrayBuffer());
    const aspect = imageAspect(raw);
    const { buf, ct } = await fitForPdf(raw, ct0, budget);
    return { uri: `data:${ct};base64,${buf.toString("base64")}`, aspect };
  } catch {
    return null;
  }
}

async function toDataUri(url: string, budget: ImgBudget = photoBudget(1)): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const ct0 = res.headers.get("content-type") || "image/jpeg";
    const raw = Buffer.from(await res.arrayBuffer());
    const { buf, ct } = await fitForPdf(raw, ct0, budget);
    return `data:${ct};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

// Sanitise an owner-supplied `terms` object to the known shape. Array fields
// become trimmed string arrays (empty lines dropped, capped for safety); string
// fields become trimmed strings. Anything unexpected is ignored. Returns
// undefined when there is no usable content, so the last page falls back to the
// existing per-charter_type default text. NOTE: textareas in the panel send one
// item per line — splitting is done client-side; here we just clean what we get.
function sanitizeTerms(input: unknown): import("@/lib/helm/proposal-template").Terms | undefined {
  if (!input || typeof input !== "object") return undefined;
  const src = input as Record<string, unknown>;
  const arr = (v: unknown): string[] =>
    (Array.isArray(v) ? v : [])
      .map((x) => (x == null ? "" : String(x)).trim())
      .filter(Boolean)
      .slice(0, 40);
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const out = {
    included: arr(src.included),
    not_included: arr(src.not_included),
    obligatory_extras: arr(src.obligatory_extras),
    free_onboard: arr(src.free_onboard),
    security_deposit: str(src.security_deposit),
    payment: str(src.payment),
    skipper: str(src.skipper),
    cancellation: str(src.cancellation),
    notes: str(src.notes),
  };
  // Drop empty fields so the persisted object stays compact.
  const t: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(out)) {
    if (Array.isArray(v) ? v.length : v) t[k] = v;
  }
  return Object.keys(t).length ? (t as import("@/lib/helm/proposal-template").Terms) : undefined;
}

// Sanitise the PER-YACHT bareboat extras posted by the combined review UI into
// the CombinedYacht shape. Drops empty/whitespace entries, trims, caps for
// safety. Returns only the keys that have content so an empty yacht stays clean
// (absent => the template renders nothing for it; weekly/crewed unchanged).
// IMPORTANT: this NEVER carries commission / price-to-agency — those are not in
// the input shape and must never reach the proposal.
function sanitizeYachtExtras(iy: CombinedInputYacht): {
  payable_at_base?: { label: string; amount?: string }[];
  security_deposit?: string;
  free_onboard?: string[];
} {
  const out: { payable_at_base?: { label: string; amount?: string }[]; security_deposit?: string; free_onboard?: string[] } = {};
  const pab = (Array.isArray(iy.payable_at_base) ? iy.payable_at_base : [])
    .map((p) => ({ label: (p?.label ?? "").toString().trim(), amount: (p?.amount ?? "").toString().trim() }))
    .filter((p) => p.label)
    .slice(0, 20)
    .map((p) => (p.amount ? { label: p.label, amount: p.amount } : { label: p.label }));
  if (pab.length) out.payable_at_base = pab;
  const dep = (iy.security_deposit ?? "").toString().trim();
  if (dep) out.security_deposit = dep;
  const fob = (Array.isArray(iy.free_onboard) ? iy.free_onboard : [])
    .map((s) => (s ?? "").toString().trim())
    .filter(Boolean)
    .slice(0, 30);
  if (fob.length) out.free_onboard = fob;
  return out;
}

// Sanitise the PER-YACHT period options ("the double") posted by the review UI
// into the CombinedYacht shape. Drops rows with no fee AND no label, trims, caps
// for safety. Returns undefined when nothing usable, so a yacht without a double
// stays clean (absent => the single-pricing money box renders as before). NEVER
// carries commission / price-to-agency — not in the input shape, never reaches it.
function sanitizePeriodOptions(iy: CombinedInputYacht):
  | { label: string; dates?: string; fee?: number; fee_disp?: string; apa_pct?: number; vat_pct?: number; note?: string }[]
  | undefined {
  // Parse a numeric field that may arrive as a number or a "€ 15,000" string.
  const num = (v: unknown): number | undefined => {
    if (v === null || v === undefined || v === "") return undefined;
    const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const rows = (Array.isArray(iy.period_options) ? iy.period_options : [])
    .map((p) => ({
      label: (p?.label ?? "").toString().trim(),
      dates: (p?.dates ?? "").toString().trim(),
      fee: num(p?.fee),
      fee_disp: (p?.fee_disp ?? "").toString().trim(),
      apa_pct: num(p?.apa_pct),
      vat_pct: num(p?.vat_pct),
      note: (p?.note ?? "").toString().trim(),
    }))
    // A row is kept when it has ANY fee (numeric or formatted) OR a label.
    .filter((p) => p.fee !== undefined || p.fee_disp || p.label)
    .slice(0, 6)
    .map((p) => ({
      label: p.label || "Option",
      ...(p.fee !== undefined ? { fee: p.fee } : {}),
      ...(p.fee_disp ? { fee_disp: p.fee_disp } : {}),
      ...(p.dates ? { dates: p.dates } : {}),
      ...(p.apa_pct !== undefined ? { apa_pct: p.apa_pct } : {}),
      ...(p.vat_pct !== undefined ? { vat_pct: p.vat_pct } : {}),
      ...(p.note ? { note: p.note } : {}),
    }));
  return rows.length ? rows : undefined;
}

function buildPeriodLine(r: RequestRow): string {
  const seg: string[] = [];
  if (r.dates_from) {
    const d = new Date(r.dates_from + "T00:00:00Z");
    if (!Number.isNaN(d.getTime())) {
      seg.push(d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).toUpperCase());
    }
  }
  if (r.area) seg.push(String(r.area).toUpperCase());
  if (r.party_size) seg.push(String(r.party_size).toUpperCase());
  return seg.join(" · ");
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const r = (await getRequest(id)) as RequestRow | null;
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "bad-json" }, { status: 400 });
  }

  const mode = body.mode || r.mode || "single";

  // White-label: travel agents are ALWAYS white-label (the attached PDF must
  // carry NO George Yachts identity — anonymous copy + neutral footer + a hard
  // deny-list guard before finalizing; the agent email itself stays George-voice
  // (B2B)). Direct clients are George-branded by default, but George can convert
  // a generated proposal to white-label via a per-request toggle — persisted in
  // extraction.white_label so it survives refresh + regenerate.
  const exForWL = (r.extraction && typeof r.extraction === "object")
    ? (r.extraction as Record<string, unknown>) : {};
  const wlPersisted = typeof exForWL.white_label === "boolean" ? (exForWL.white_label as boolean) : null;
  const wlBody = typeof body.white_label === "boolean" ? (body.white_label as boolean) : null;
  const whiteLabel = r.request_type === "travel_agent"
    ? true
    : (wlBody !== null ? wlBody : (wlPersisted ?? false));

  // CHARTER TYPE — weekly (default) | bareboat | daily | custom. Validated
  // against the 4 values; anything else (or absent) → weekly, so the existing
  // crewed-weekly flow is the untouched fallback. Persisted in the extraction
  // JSON (same pattern as white_label / featured_index), seeded from the panel.
  const VALID_CT = new Set(["weekly", "bareboat", "daily", "custom"]);
  const ctBody = typeof body.charter_type === "string" && VALID_CT.has(body.charter_type)
    ? (body.charter_type as "weekly" | "bareboat" | "daily" | "custom") : null;
  const ctPersisted = typeof exForWL.charter_type === "string" && VALID_CT.has(exForWL.charter_type as string)
    ? (exForWL.charter_type as "weekly" | "bareboat" | "daily" | "custom") : null;
  const charterType = ctBody ?? ctPersisted ?? "weekly";

  // CREW & EXTRAS note — optional free text, rendered verbatim. body wins; else
  // keep whatever was persisted. Empty string clears it.
  const crewBody = typeof body.crew_note === "string" ? body.crew_note.trim() : null;
  const crewPersisted = typeof exForWL.crew_note === "string" ? (exForWL.crew_note as string) : "";
  const crewNote = (crewBody !== null ? crewBody : crewPersisted) || "";

  // OWNER-SELECTABLE last-page TERMS — optional object. body wins (the panel
  // always sends the current editor state, incl. cleared fields); else keep
  // whatever was persisted. Sanitised to the known shape: array fields => string
  // arrays (trimmed, empties dropped); string fields => trimmed strings. An empty
  // result becomes undefined so the last page falls back to the existing default.
  const termsBody = sanitizeTerms(body.terms);
  const termsPersisted = sanitizeTerms(exForWL.terms);
  // body provided (even if it sanitises to empty => owner cleared it) wins; else
  // fall back to persisted. `null` => caller did not include a terms key at all.
  const termsResolved = ("terms" in body) ? termsBody : termsPersisted;

  // Persist the direct-client white-label toggle + charter_type + crew_note so
  // they survive refresh + regenerate. Spread the existing extraction first so
  // featured_index / white_label / opens / yachts (re-read later in the combined
  // branch) are NOT dropped. Only the direct-client WL toggle is gated; the
  // charter type + crew note always persist when the panel sends them.
  const wlPatch = (wlBody !== null && r.request_type !== "travel_agent") ? { white_label: whiteLabel } : {};
  // Persist terms only when the panel sent a terms key (so we never clobber a
  // stored object on a generate that omits it). undefined => store `null` so the
  // key is explicitly cleared in the JSON (and re-reads fall back to default).
  const termsPatch = ("terms" in body) ? { terms: termsResolved ?? null } : {};
  if (ctBody !== null || crewBody !== null || ("terms" in body) || (wlBody !== null && r.request_type !== "travel_agent")) {
    await saveExtraction(id, { ...exForWL, ...wlPatch, ...termsPatch, charter_type: charterType, crew_note: crewNote });
  }

  // FORMAL ADDRESSING — never a bare first name. No surname => stop and ask.
  const addr = formalAddress({ title: r.client_title, surname: r.client_surname, isFamily: r.client_is_family });
  if (!addr.salutation) {
    return NextResponse.json(
      { error: "Client surname is required for formal addressing. Add a title + surname on the request first." },
      { status: 400 },
    );
  }

  // ============================================================
  // COMBINED MULTI-YACHT — one proposal, N yachts, sorted cheapest -> priciest
  // by deterministic all-in. Each yacht's pricing is computed in code (never
  // the AI); a per-yacht server guard rejects a missing/<=0 required figure.
  // ============================================================
  if (mode === "combined") {
    const inYachts: CombinedInputYacht[] = Array.isArray(body.yachts) ? body.yachts : [];
    if (!inYachts.length) {
      return NextResponse.json({ error: "No yachts to generate. Extract the supplier email first." }, { status: 400 });
    }

    // SERVER-SIDE STOP GUARD per yacht (defense in depth behind the UI gate).
    for (let i = 0; i < inYachts.length; i++) {
      const p = inYachts[i]?.pricing || {};
      const pm = p.mode || (p.all_inclusive_total != null ? "all_inclusive" : p.extras_text ? "plus_extras" : "breakdown");
      const label = inYachts[i]?.vessel?.name ? `"${inYachts[i].vessel!.name}"` : `#${i + 1}`;
      // A "double" (period_options with >=1 fee/label) carries its own per-period
      // fees, so the single charter-fee requirement does not apply to it.
      const hasPeriods = !!sanitizePeriodOptions(inYachts[i]);
      if (hasPeriods) continue;
      if (pm === "day_charter") {
        const hd = p.half_day_rate, fd = p.full_day_rate;
        if ((hd == null || Number(hd) <= 0) && (fd == null || Number(fd) <= 0)) {
          return NextResponse.json({ error: `Yacht ${label}: enter a half-day or full-day rate. Nothing was generated.` }, { status: 400 });
        }
      } else if (pm === "all_inclusive") {
        if (p.all_inclusive_total == null || Number(p.all_inclusive_total) <= 0) {
          return NextResponse.json({ error: `Yacht ${label}: confirm an all-inclusive total greater than 0. Nothing was generated.` }, { status: 400 });
        }
      } else if ((p.charter_fee === null || p.charter_fee === undefined) && !p.extras_text) {
        return NextResponse.json({ error: `Yacht ${label}: confirm a charter fee, or mark 'plus extras'. Nothing was generated.` }, { status: 400 });
      }
    }

    try {
      const combinedMedia = (r.combined_media && typeof r.combined_media === "object") ? r.combined_media : {};

      // Auto-attach REAL fleet photos when a proposed yacht is one of our own
      // (exact normalized-name match). Fetched ONCE here (not per yacht), and
      // only fills a yacht that has NO manual main_url — manual media always
      // wins. Skipped for white-label (the agent presents it as their own).
      const fleetPhotos = whiteLabel
        ? {}
        : await fleetPhotosForNames(inYachts.map((iy) => iy.vessel?.name || ""));
      // The Fleet Book (2026-10-02): a yacht built once. Its photos, one-line
      // description, Inside Info, crew line and brochure fill in wherever the
      // card is silent. Order of precedence on every field: George's card,
      // then the folder, then our own site photos / the AI.
      const dossiers = await dossiersForNames(inYachts.map((iy) => iy.vessel?.name || ""));

      // Every yacht adds a full-page photo (and up to three strip photos), so
      // the squeeze is chosen from how many share the file - a long shortlist
      // starts tight enough to render ONCE. See photoBudget.
      const budget = photoBudget(inYachts.length);

      // Build each yacht (compute pricing + compose copy + embed its photo) in
      // parallel, then sort. allInNumber is the deterministic sort key.
      const built = await Promise.all(inYachts.map(async (iy, i) => {
        const v = iy.vessel || {};
        const content = iy.content || {};
        const pricing: PricingInput = {
          currency: iy.pricing?.currency || "EUR",
          mode: iy.pricing?.mode || undefined,
          charter_fee: iy.pricing?.charter_fee ?? null,
          apa_pct: iy.pricing?.apa_pct ?? null,
          apa_amount: iy.pricing?.apa_amount ?? null,
          vat_pct: iy.pricing?.vat_pct ?? null,
          vat_amount: iy.pricing?.vat_amount ?? null,
          extras_text: iy.pricing?.extras_text || null,
          all_inclusive_total: iy.pricing?.all_inclusive_total ?? null,
          discount_pct: iy.pricing?.discount_pct ?? null,
          relocation_fee: iy.pricing?.relocation_fee ?? null,
          relocation_note: iy.pricing?.relocation_note ?? null,
          all_in_override: iy.pricing?.all_in_override ?? null,
          half_day_rate: iy.pricing?.half_day_rate ?? null,
          full_day_rate: iy.pricing?.full_day_rate ?? null,
          half_day_label: iy.pricing?.half_day_label ?? null,
          full_day_label: iy.pricing?.full_day_label ?? null,
        };

        const supplierFacts = [
          v.spec_line ? `Spec: ${v.spec_line}` : "",
          content.crew_line ? `Crew: ${content.crew_line}` : "",
          content.highlights?.length ? `Highlights: ${content.highlights.join("; ")}` : "",
          content.water_toys?.length ? `Water toys: ${content.water_toys.join("; ")}` : "",
          content.tech_specs?.length ? `Specs: ${content.tech_specs.map((s) => `${s[0]} ${s[1]}`).join("; ")}` : "",
          content.accommodation?.length ? `Accommodation: ${cabinText(content.accommodation)}` : "",
        ].filter(Boolean).join("\n") || (v.name ? `${v.name}${v.type ? ` ${v.type}` : ""}` : "the yacht");

        const dossier = whiteLabel ? undefined : dossiers[dossierKey(v.name)];
        // A card that only says "Based in Athens" takes the folder's real highlights.
        const highlights = onlyHomePort(content.highlights) && dossier?.highlights?.length
          ? dossier.highlights : (Array.isArray(content.highlights) ? content.highlights : []);
        // The folder's own words stand in for the AI when the folder is
        // complete; the AI is only asked for what the folder lacks.
        const folderComplete = !!(dossier?.description && dossier?.inside_info);
        const info = folderComplete
          ? { description: dossier!.description!, inside_info: dossier!.inside_info!, crew_line: dossier?.crew_line ?? content.crew_line ?? "" }
          : await composeYachtInsideInfo({
              vessel_name: v.name || "the yacht",
              vessel_type: v.type,
              spec_line: v.spec_line,
              supplier_facts: supplierFacts,
              brief: r.brief || undefined,
              occasion: r.occasion || undefined,
              anonymous: whiteLabel,
            }).then((ai) => ({
              description: dossier?.description || ai.description,
              inside_info: dossier?.inside_info || ai.inside_info,
              crew_line: dossier?.crew_line || ai.crew_line,
            }));
        // George's own words beat the AI every time: his card note becomes the
        // Inside Info verbatim (em dashes normalised, clamped to the exact
        // 240-char budget the page renders). Crew line stays fact-guarded AI.
        const manualNote =
          typeof iy.manual_note === "string"
            ? iy.manual_note.replace(/\s*[—–]\s*/g, ", ").trim().slice(0, 240)
            : "";

        // per-yacht media, keyed by the ORIGINAL card index (media_index) so an
        // excluded yacht earlier in the list never shifts another yacht's photos.
        const media = combinedMedia[String(iy.media_index ?? i)] || {};
        // Manual main photo wins. If absent, fall back to a REAL fleet photo
        // when this yacht is one of our own (exact-name match; [] otherwise).
        const fleetMain = media.main_url ? "" : (dossier?.main_url || fleetPhotos[v.name || ""]?.[0] || "");
        const mainSrc = media.main_url || fleetMain;
        const mainFetched = mainSrc ? await toDataUriWithAspect(optimizedUrl(mainSrc), budget) : null;
        const mainImg = mainFetched?.uri ?? null;
        const mainAspect = mainFetched?.aspect ?? null;
        // Gallery strip (Helm v2): up to 3 extra photos under the hero. Manual
        // extra_urls (when George pastes them on the card) win; otherwise our
        // own fleet photos 2-4 for an exact-name fleet yacht. Supplier yachts
        // with a single photo simply render as before.
        const extraUrls: string[] = Array.isArray((media as { extra_urls?: unknown }).extra_urls)
          ? ((media as { extra_urls: unknown[] }).extra_urls.filter((u) => typeof u === "string") as string[])
          : [];
        const folderExtras = dossier?.extra_urls?.length ? dossier.extra_urls : [];
        const gallerySrcs = (extraUrls.length ? extraUrls : folderExtras.length ? folderExtras : (fleetPhotos[v.name || ""] || []).slice(1, 4)).slice(0, 3);
        const galleryImgs = (
          await Promise.all(gallerySrcs.map((u) => toDataUri(optimizedUrl(u), budget)))
        ).filter((g): g is string => !!g);
        // Date note: only when the card's dates really differ from the ones the
        // client asked for (George, 3 December 2026). Unreadable dates say nothing.
        const dateNote = datesDiffer({ from: v.date_from, to: v.date_to }, { from: r.dates_from, to: r.dates_to })
          ? DATE_NOTE : undefined;
        const links: Record<string, string> = {};
        // Operator-vetted: include the brochure link as provided (George confirms white-label).
        if (media.brochure_url) links.brochure = media.brochure_url;
        else if (dossier?.brochure_url) links.brochure = dossier.brochure_url;

        const specStrip = (Array.isArray(content.tech_specs) ? content.tech_specs : []).slice(0, 3) as [string, string][];
        // PER-YACHT bareboat extras — this yacht's OWN money-box extras (absent
        // => nothing renders). Commission is never in this shape.
        const extras = sanitizeYachtExtras(iy);
        // "THE DOUBLE": same yacht quoted across 2+ durations (absent => the
        // single-pricing money box renders as before). CLIENT-facing fees only.
        const periodOptions = sanitizePeriodOptions(iy);
        const yacht: CombinedYacht = {
          name: v.name || "Yacht",
          type: v.type || undefined,
          // George's explicit choice, if he made one. assignTierLabels never
          // overwrites an existing label, so setting it here is enough to win.
          ...(iy.tier_label && iy.tier_label.trim()
            ? { tier_label: iy.tier_label.trim().slice(0, 40) } : {}),
          spec_line: v.spec_line || undefined,
          voyage_line: voyageLine(v.embarkation, v.disembarkation, v.date_from, v.date_to),
          spec_strip: specStrip.length ? specStrip : undefined,
          description: info.description,
          inside_info: manualNote || info.inside_info,
          // Salon-only magazine detail — the extraction already knows toys,
          // layout and highlights; the live page shows them, the PDF stays lean.
          ...(() => {
            const se = {
              ...(highlights.length ? { highlights: highlights.slice(0, 8).map(String) } : {}),
              ...(Array.isArray(content.water_toys) && content.water_toys.length
                ? { water_toys: content.water_toys.slice(0, 14).map(String) } : {}),
              ...(Array.isArray(content.accommodation) && content.accommodation.length
                ? { accommodation: cabinPairs(content.accommodation).slice(0, 8) } : {}),
              ...(Array.isArray(content.distinctions) && content.distinctions.length
                ? { distinctions: content.distinctions.slice(0, 5).map(String) } : {}),
              ...(Array.isArray(content.testimonials) && content.testimonials.length
                ? { testimonials: content.testimonials.slice(0, 3).map(String) } : {}),
            };
            return Object.keys(se).length ? { salon_extras: se } : {};
          })(),
          ...(info.crew_line ? { crew_line: info.crew_line } : {}),
          pricing,
          links: Object.keys(links).length ? links : undefined,
          ...(mainAspect ? { main_aspect: Math.round(mainAspect * 100) / 100 } : {}),
          images: {
            ...(mainImg ? { main: mainImg } : {}),
            ...(galleryImgs[0] ? { g1: galleryImgs[0] } : {}),
            ...(galleryImgs[1] ? { g2: galleryImgs[1] } : {}),
            ...(galleryImgs[2] ? { g3: galleryImgs[2] } : {}),
          },
          ...(dateNote ? { date_note: dateNote } : {}),
          ...(extras.payable_at_base ? { payable_at_base: extras.payable_at_base } : {}),
          ...(extras.security_deposit ? { security_deposit: extras.security_deposit } : {}),
          ...(extras.free_onboard ? { free_onboard: extras.free_onboard } : {}),
          ...(periodOptions ? { period_options: periodOptions } : {}),
        };
        const ain = allInNumber(pricing);
        // For a "double" with no top-level fee, sort by the LOWEST period fee so
        // it still lands sensibly on the cheapest→priciest ladder.
        const periodSortKey = periodOptions
          ? periodOptions.reduce((min, p) => {
              // Prefer the numeric fee; fall back to digits in the formatted string.
              const n = p.fee ?? Number((p.fee_disp || "").replace(/[^0-9.]/g, ""));
              return Number.isFinite(n) && n > 0 ? Math.min(min, n) : min;
            }, Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY;
        const sortKey = ain
          ?? (pricing.charter_fee != null ? Number(pricing.charter_fee) : periodSortKey);
        return { yacht, sortKey };
      }));

      // Helm v2 (George's PDF critique): EVERY yacht carries a tier eyebrow so
      // the ladder reads as a curated narrative, not an unlabeled list. Tiers
      // are price terciles over the already-sorted ladder: bottom third "The
      // Considered Value", middle "The Balanced Choice", top "The Statement".
      // A pinned lead keeps "Our Recommendation" untouched.
      const assignTierLabels = (ys: CombinedYacht[]) => {
        const n = ys.length;
        if (!n) return;
        ys.forEach((y, i) => {
          if (y.tier_label) return; // never overwrite (e.g. Our Recommendation)
          if (n === 1) { y.tier_label = "The Considered Choice"; return; }
          const t = i / (n - 1); // 0..1 across the price ladder
          y.tier_label = t <= 1 / 3 ? "The Considered Value" : t >= 2 / 3 ? "The Statement" : "The Balanced Choice";
        });
      };

      // Order: by default the deterministic cheapest→priciest value-ladder.
      // If George pinned a "lead" yacht (extraction.featured_index), that one
      // goes first (cover + lead) and the REST keep the price-ladder among
      // themselves. featured_index refers to the input/built order.
      const featuredIndex: number | null =
        typeof exForWL.featured_index === "number" ? (exForWL.featured_index as number) : null;

      // featured_index is the ORIGINAL CARD index - the panel stores it the
      // moment George presses "Set as cover", before any exclusion. `built`,
      // however, only holds the INCLUDED yachts, so as soon as one card is
      // excluded the positions no longer line up and built[featured_index]
      // picked a DIFFERENT yacht ("it chooses whatever it likes" - George).
      // Same class of bug that media_index already fixes for the photos, so
      // resolve it the same way: match on media_index, and only fall back to
      // the positional reading for older payloads that carry no media_index.
      // A featured yacht that is now excluded simply finds nothing and the
      // proposal falls back to the plain price ladder, which is correct.
      const featuredPos: number = (() => {
        if (featuredIndex === null) return -1;
        const byMedia = inYachts.findIndex((iy) => iy.media_index === featuredIndex);
        if (byMedia >= 0) return byMedia;
        const hasMediaIndex = inYachts.some((iy) => typeof iy.media_index === "number");
        return hasMediaIndex ? -1 : featuredIndex;
      })();

      let sorted: CombinedYacht[];
      if (featuredPos >= 0 && featuredPos < built.length) {
        const feat = built[featuredPos];
        const rest = built.filter((_, i) => i !== featuredPos).sort((a, b) => a.sortKey - b.sortKey);
        // George's own label wins; the pin only supplies the default.
        if (!feat.yacht.tier_label) feat.yacht.tier_label = "Our Recommendation";
        assignTierLabels(rest.map((b) => b.yacht));
        sorted = [feat.yacht, ...rest.map((b) => b.yacht)];
      } else {
        built.sort((a, b) => a.sortKey - b.sortKey);
        sorted = built.map((b) => b.yacht);
        assignTierLabels(sorted);
      }

      // cover image = the lead/first yacht's photo (falls back to the first
      // yacht that has one)
      const images: Record<string, string | null> = {};
      const withPhoto = sorted.find((y) => y.images?.main);
      if (withPhoto?.images?.main) images.cover = withPhoto.images.main as string;

      // White label (2026-12-07): an advisor forwards the PDF as their own, so
      // an empty "YACHT IMAGE" box must never reach them (it did on 5/11).
      // Stop here, before any AI call or render, and say which yacht.
      if (whiteLabel) {
        const noPhoto = sorted.filter((y) => !y.images?.main).map((y) => y.name);
        if (noPhoto.length) {
          return NextResponse.json({
            error: `Nothing was made: ${noPhoto.join(", ")} ${noPhoto.length === 1 ? "has" : "have"} no photo (or the photo could not be loaded). ` +
              `Add a photo on the card, or exclude the yacht, then press Generate again.`,
          }, { status: 400 });
        }
      }

    // 2026-10-18: a later edition for the same client says so in one line.
    const editionUpdateNote = (() => {
      const exn = (r.extraction && typeof r.extraction === "object" ? r.extraction : {}) as { edition_no?: unknown; edition_history?: { replaced?: boolean }[] };
      const n = Number(exn.edition_no);
      if (!Number.isFinite(n) || n < 2) return undefined;
      const last = Array.isArray(exn.edition_history) ? exn.edition_history[exn.edition_history.length - 1] : undefined;
      return last && last.replaced === false
        ? `This is an updated selection (edition No. ${n}) that ADDS new yachts to the ones the client already received, following your conversation.`
        : `This is a new, updated selection (edition No. ${n}) that REPLACES the earlier one the client received, following your conversation and what they told you they prefer now.`;
    })();
      const summary = sorted.map((y) => {
        // A "double" summarises its quoted durations (e.g. "5 nights € 15,000;
        // 7 nights € 17,857") rather than a single headline fee.
        if (Array.isArray(y.period_options) && y.period_options.length) {
          // When the broker filled APA/VAT %, the PDF shows a full all-in
          // breakdown per period — say so; otherwise note "plus APA and VAT".
          const hasBreakdown = y.period_options.some(
            (p) => p.apa_pct !== undefined || p.vat_pct !== undefined,
          );
          const opts = y.period_options
            .map((p) => {
              const fee = p.fee !== undefined ? fmtEur(p.fee) : (p.fee_disp || "");
              return `${p.label}${fee ? ` ${fee}` : ""}`;
            })
            .join("; ");
          const tail = hasBreakdown
            ? " (each shown with a full APA, VAT and all-in breakdown)"
            : " (plus APA and VAT)";
          return `${y.name}${y.spec_line ? ` - ${y.spec_line}` : ""} - ${opts}${tail}`;
        }
        const pr = computePricing(y.pricing);
        return `${y.name}${y.spec_line ? ` - ${y.spec_line}` : ""} - ${pr.headline}${pr.all_inclusive ? " all-inclusive (APA, VAT and extras included)" : pr.extras_mode ? "" : " plus APA and VAT"}`;
      }).join("\n");

      const [intro, email_draft] = await Promise.all([
        // White-label: the PDF intro is anonymous (the agent forwards the PDF to
        // their client). The accompanying EMAIL, however, is an agent-facing cover
        // note (George -> agent): it tells the agent the PDF is white-label to
        // forward as their own and that commission terms are in the partnership
        // PDF. So the email is NOT anonymous and is NOT white-label guarded.
        composeCombinedIntro({ salutation: addr.salutation, occasion: r.occasion || undefined, brief: r.brief || undefined, yacht_summary: summary, anonymous: whiteLabel }),
        composeEmail({ salutation: addr.salutation, occasion: r.occasion || undefined, brief: r.brief || undefined, selection_summary: summary, agent: whiteLabel, update_note: editionUpdateNote }),
      ]);

      // GEORGE-WRITTEN itinerary pages (max 2). Server-side clamps mirror the
      // panel's hard limits (title 30 / leg 34 / note 110 / 8 days) so a
      // hand-crafted request can never overflow the A4 page geometry.
      const cleanWeeks = (Array.isArray(body.custom_weeks) ? body.custom_weeks : [])
        .slice(0, 2)
        .map((w: { title?: unknown; days?: unknown }) => ({
          title: String(w?.title ?? "").trim().slice(0, 30),
          days: (Array.isArray(w?.days) ? w.days : [])
            .map((x: { leg?: unknown; note?: unknown }) => ({
              leg: String(x?.leg ?? "").trim().slice(0, 34),
              note: String(x?.note ?? "").replace(/\s*[—–]\s*/g, ", ").trim().slice(0, 110),
            }))
            .filter((x: { leg: string }) => x.leg)
            .slice(0, 8),
        }))
        .filter((w: { title: string; days: unknown[] }) => w.title && w.days.length);

      const proposal = buildCombinedProposal(
        {
          // White-label cover carries no client/agent name (the agent presents it).
          coverName: whiteLabel ? null : addr.coverName,
          period: monthYearLine(r),
          guests: r.party_size || undefined,
          area: r.area || undefined,
          intro_letter: intro,
          images,
        },
        sorted,
        { no_myba: !!r.no_myba, show_ghost_credit: r.show_ghost_credit !== false, white_label: whiteLabel, charter_type: charterType, crew_note: crewNote, terms: termsResolved },
      );

      if (cleanWeeks.length) proposal.custom_weeks = cleanWeeks;
      // White-label look (2026-12-07): the ivory paper edition by default. The
      // settings row helm_advisor_pdf_style = "classic" brings back the navy
      // document with no deploy (George's way back).
      if (whiteLabel) {
        const style = await getSetting("helm_advisor_pdf_style").catch(() => null);
        proposal.pdf_style = (style ?? "").trim().toLowerCase() === "classic" ? "classic" : "ivory";
      }
      // George's own cover sub-line (max 100 chars = two elegant centered
      // lines). Empty => the template's guarded auto line.
      const coverLine =
        typeof body.cover_line === "string"
          ? body.cover_line.replace(/\s*[—–]\s*/g, ", ").trim().slice(0, 100)
          : "";
      if (coverLine) proposal.cover_line = coverLine;

      const html = buildProposalHtml(proposal);
      // HARD WHITE-LABEL GUARD — abort if any George Yachts token survives.
      if (whiteLabel) assertWhiteLabelClean({ html, title: "Charter Proposal", filename: "Charter_Proposal.pdf" });
      const pdf = await renderWithinEmailLimit(html, "combined");
      const path = await uploadProposalPdf(id, pdf);
      const combinedSubject = subjectWithRef(email_draft.subject, r.created_at);
      stripBakedImages(proposal as unknown as Record<string, unknown>); // PDF is rendered+uploaded; base64 no longer needed
      await saveGenerated(id, {
        proposal_json: proposal,
        proposal_pdf_path: path,
        email_subject: combinedSubject,
        email_intro: email_draft.body,
        mode: "combined",
        client_name: addr.coverName,
      });
      return NextResponse.json({ ok: true, proposal_pdf_path: path, email_subject: combinedSubject, email_intro: email_draft.body, yachts: sorted.length });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  // CONFIRMED pricing (from the review screen). No math is trusted from the
  // AI; compute_pricing runs here on the human-confirmed numbers.
  const p = body.pricing || {};
  const pricing: PricingInput = {
    currency: p.currency || "EUR",
    mode: p.mode || undefined,
    charter_fee: p.charter_fee ?? null,
    apa_pct: p.apa_pct ?? null,
    apa_amount: p.apa_amount ?? null,
    vat_pct: p.vat_pct ?? null,
    vat_amount: p.vat_amount ?? null,
    extras_text: p.extras_text || null,
    all_inclusive_total: p.all_inclusive_total ?? null,
    discount_pct: p.discount_pct ?? null,
    relocation_fee: p.relocation_fee ?? null,
    relocation_note: p.relocation_note ?? null,
    all_in_override: p.all_in_override ?? null,
    half_day_rate: p.half_day_rate ?? null,
    full_day_rate: p.full_day_rate ?? null,
    half_day_label: p.half_day_label ?? null,
    full_day_label: p.full_day_label ?? null,
    details: Array.isArray(body.details) ? body.details : [],
  };

  // SERVER-SIDE STOP GUARD (defense in depth behind the UI's disabled button).
  const pricingMode = pricing.mode
    || (pricing.all_inclusive_total != null ? "all_inclusive" : pricing.extras_text ? "plus_extras" : "breakdown");
  if (pricingMode === "day_charter") {
    const hd = pricing.half_day_rate, fd = pricing.full_day_rate;
    if ((hd == null || Number(hd) <= 0) && (fd == null || Number(fd) <= 0)) {
      return NextResponse.json(
        { error: "Unresolved pricing: enter a half-day or full-day rate. Nothing was generated." },
        { status: 400 },
      );
    }
  } else if (pricingMode === "all_inclusive") {
    if (pricing.all_inclusive_total == null || Number(pricing.all_inclusive_total) <= 0) {
      return NextResponse.json(
        { error: "Unresolved pricing: confirm an all-inclusive total greater than 0. Nothing was generated." },
        { status: 400 },
      );
    }
  } else if ((pricing.charter_fee === null || pricing.charter_fee === undefined) && !pricing.extras_text) {
    return NextResponse.json(
      { error: "Unresolved pricing: confirm a charter fee, or mark 'plus extras'. Nothing was generated." },
      { status: 400 },
    );
  }

  try {
    const v = body.vessel || {};
    const content = body.content || {};

    // Confidentiality-safe facts for the AI: ONLY the extracted content +
    // spec line, never the raw broker email.
    const supplierFacts = [
      v.spec_line ? `Spec: ${v.spec_line}` : "",
      content.crew_line ? `Crew: ${content.crew_line}` : "",
      content.highlights?.length ? `Highlights: ${content.highlights.join("; ")}` : "",
      content.water_toys?.length ? `Water toys: ${content.water_toys.join("; ")}` : "",
      content.tech_specs?.length ? `Specs: ${content.tech_specs.map((s: [string, string]) => `${s[0]} ${s[1]}`).join("; ")}` : "",
      content.accommodation?.length ? `Accommodation: ${cabinText(content.accommodation)}` : "",
    ].filter(Boolean).join("\n") || (v.name ? `${v.name}${v.type ? ` ${v.type}` : ""}` : "the yacht");

    const narr = await composeSingleNarrative({
      vessel_name: v.name || "the yacht",
      vessel_type: v.type,
      spec_line: v.spec_line,
      supplier_facts: supplierFacts,
      brief: r.brief || undefined,
      occasion: r.occasion || undefined,
      anonymous: whiteLabel,
    });

    // ---- media: base64-embed web-optimized vessel photos into the PDF; add a
    // brochure button (agency-domain brochure links are WITHHELD — confidentiality).
    const photoUrls = (Array.isArray(r.vessel_photos) ? r.vessel_photos : [])
      .map((p) => p?.url)
      .filter((u): u is string => !!u);
    // Auto-attach REAL fleet photos ONLY when no manual photo was uploaded and
    // this isn't white-label. Exact normalized-name match; [] otherwise. Manual
    // photos always win. Inside the try/catch so a Sanity hiccup never fails gen.
    const sourceUrls = (photoUrls.length === 0 && !whiteLabel)
      ? (await fleetPhotosForNames([v.name || ""]))[v.name || ""] || []
      : photoUrls;
    const dataUris = await Promise.all(sourceUrls.map((u) => toDataUri(optimizedUrl(u))));
    const imgs = dataUris.filter((d): d is string => !!d);
    const mediaImages: Record<string, string | null> = {};
    const SLOTS = ["cover", "experience", "interior1", "interior2", "exterior", "closing"];
    imgs.slice(0, 6).forEach((d, i) => { mediaImages[SLOTS[i]] = d; });
    const galleryImgs = imgs.slice(6);
    const mediaLinks: Record<string, string> = { ...(v.links || {}) };
    // Operator-vetted: include the brochure link as provided (George confirms white-label).
    if (r.brochure_url) mediaLinks.brochure = r.brochure_url;

    const yacht: SingleYacht = {
      name: v.name || "Yacht",
      type: v.type || undefined,
      spec_line: v.spec_line || undefined,
      period_line: v.period_line || buildPeriodLine(r),
      voyage_line: voyageLine(v.embarkation, v.disembarkation, v.date_from, v.date_to),
      price_sub: v.price_sub || undefined,
      experience_title: narr.experience_title,
      experience_paras: narr.experience_paras,
      highlights: Array.isArray(content.highlights) ? content.highlights : [],
      accommodation: cabinPairs(content.accommodation),
      crew_line: content.crew_line || undefined,
      water_toys: Array.isArray(content.water_toys) ? content.water_toys : [],
      tech_specs: Array.isArray(content.tech_specs) ? content.tech_specs : [],
      pricing,
      gallery: galleryImgs.length ? galleryImgs : undefined,
      gallery_slots: imgs.length === 0 ? 4 : undefined,
      links: Object.keys(mediaLinks).length ? mediaLinks : undefined,
      images: mediaImages,
    };
    const proposal = buildSingleProposal(yacht, {
      no_myba: !!r.no_myba,
      show_ghost_credit: r.show_ghost_credit !== false,
      white_label: whiteLabel,
      charter_type: charterType,
      crew_note: crewNote,
      terms: termsResolved,
    });

    const pr = computePricing(pricing);
    const email_draft = await composeEmail({
      salutation: addr.salutation,
      occasion: r.occasion || undefined,
      brief: r.brief || undefined,
      selection_summary: `${yacht.name}${v.spec_line ? ` - ${v.spec_line}` : ""} - ${pr.headline}${pr.all_inclusive ? " all-inclusive (APA, VAT and extras included)" : pricing.extras_text ? "" : " plus APA and VAT"}`,
      agent: whiteLabel,
    });
    // NOTE: no white-label guard on the email - it is an agent-facing cover note
    // (George -> agent) and naming George Yachts here is intended. The white-label
    // guard stays on the PDF below (that is what the agent forwards to the client).

    const html = buildProposalHtml(proposal);
    // HARD WHITE-LABEL GUARD — abort if any George Yachts token survives.
    if (whiteLabel) assertWhiteLabelClean({ html, title: yacht.name, filename: "Charter_Proposal.pdf" });
    const pdf = await renderWithinEmailLimit(html, "single");
    const path = await uploadProposalPdf(id, pdf);

    const singleSubject = subjectWithRef(email_draft.subject, r.created_at);
    stripBakedImages(proposal as unknown as Record<string, unknown>); // PDF is rendered+uploaded; base64 no longer needed
    await saveGenerated(id, {
      proposal_json: proposal,
      proposal_pdf_path: path,
      email_subject: singleSubject,
      email_intro: email_draft.body,
      mode: "single",
      client_name: addr.coverName,
    });

    return NextResponse.json({
      ok: true,
      proposal_pdf_path: path,
      email_subject: singleSubject,
      email_intro: email_draft.body,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
