// POST /api/helm/:id/extract-picked — Phase 2 of the two-phase picker
// (2026-07-18). Given the supplier email + the yacht NAMES George ticked, extract
// full detail for ONLY those and APPEND them to the request (existing yachts and
// all the broker's work on them are untouched — new yachts take the next
// indexes). Turns the request into combined mode and keeps the supplier text on
// the record. Nothing is computed or sent here.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { getRequest, saveExtraction } from "@/lib/helm-admin";
import { applyDossiers } from "@/lib/helm/dossier";
import { createServiceClient } from "@/lib/supabase-server";
import { extractPickedYachts } from "@/lib/helm/extract";
import { detectYachtBlocks, detectHeaderLikeNames, anchorBlocks, yachtKey } from "@/lib/helm/supplier-parse";

export const runtime = "nodejs";
// 300: these call the same extractor as /extract. A big paste (a whole fleet
// with brochures) needs the same ceiling; 60 timed out with a plain-text 504.
export const maxDuration = 300;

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

const norm = (n: unknown) => String(n ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  // useImported → extract from the supplier email(s) already imported from Gmail
  // (brochures already transcribed into supplier_raw). Otherwise a fresh paste.
  const useImported = body?.useImported === true;
  const text = (useImported ? (r.supplier_raw ?? "") : (body?.text ?? "")).toString().trim();
  let names = Array.isArray(body?.names) ? (body.names as unknown[]).map(String).filter(Boolean) : [];
  if (!text) return NextResponse.json({ error: "The supplier email is missing." }, { status: 400 });

  const ex0 = (r.extraction && typeof r.extraction === "object") ? (r.extraction as Record<string, unknown>) : {};
  const onCards = Array.isArray(ex0.yachts) ? (ex0.yachts as { vessel_name?: { value?: unknown } }[]) : [];
  // missingOnly: no typing at all. The yacht list is read DETERMINISTICALLY
  // from the imported emails (headers, "N guests | N cabins" lines), every
  // name already on a card is dropped, and only the rest is extracted, each
  // from its own slice of the email. Works the same for 6 yachts or 45, and
  // is the one-click answer to the "N of M extracted" banner.
  if (body?.missingOnly === true) {
    const hb = detectYachtBlocks(text);
    const detected = anchorBlocks(text, [...new Set([...hb.map((b) => b.name), ...detectHeaderLikeNames(text)])], hb).map((b) => b.name);
    const haveKeys = new Set(onCards.map((y) => yachtKey(String(y?.vessel_name?.value ?? ""))));
    names = detected.filter((n) => !haveKeys.has(yachtKey(n)));
    if (!names.length) {
      return NextResponse.json({ ok: true, added: 0, total: onCards.length, detected: detected.length, names: [], note: `Every yacht named in the imported emails (${detected.length}) is already on a card.` });
    }
  }
  if (!names.length) return NextResponse.json({ error: "Tick at least one yacht to add." }, { status: 400 });

  try {
    const rr = r as unknown as { dates_from?: string | null; dates_to?: string | null; area?: string | null };
    const result = await extractPickedYachts(text, names, r.brief || undefined, { dates_from: rr.dates_from ?? null, dates_to: rr.dates_to ?? null, area: rr.area ?? null });
    const added = result.yachts;
    if (!added.length) {
      return NextResponse.json({ error: "Could not extract the picked yachts from this email. Try again." }, { status: 400 });
    }

    const ex = (r.extraction && typeof r.extraction === "object") ? (r.extraction as Record<string, unknown>) : {};
    const existing = Array.isArray(ex.yachts) ? (ex.yachts as { vessel_name?: { value?: unknown } }[]) : [];
    // De-dup by vessel name so a re-scan of the same email never doubles a yacht;
    // existing indexes (and all the broker's work keyed by index) never move.
    const have = new Set(existing.map((y) => norm(y?.vessel_name?.value)));
    const fresh = (added as { vessel_name?: { value?: unknown } }[]).filter((y) => {
      const k = norm(y?.vessel_name?.value);
      if (!k || have.has(k)) return false;
      have.add(k);
      return true;
    });
    if (!fresh.length) {
      return NextResponse.json({ error: "Those yachts are already on this proposal." }, { status: 400 });
    }

    // Which of the asked-for names came back (the banner names any that did not).
    const filled = (await applyDossiers({ yachts: fresh as unknown[] })).yachts ?? [];
    const extraction: Record<string, unknown> = { ...ex, yachts: [...existing, ...filled], ...(result.reconciliation ? { reconciliation: result.reconciliation } : {}) };
    if (!ex.suggested_charter_type && result.suggested_charter_type) extraction.suggested_charter_type = result.suggested_charter_type;
    if (!ex.suggested_terms && result.suggested_terms) extraction.suggested_terms = result.suggested_terms;
    await saveExtraction(id, extraction);

    // Combined mode (so the yacht cards render). Append the supplier text to the
    // record ONLY for a fresh paste — when useImported, it is already in supplier_raw.
    const db = createServiceClient();
    const sep = "\n\n----- SUPPLIER EMAIL (picked yachts) -----\n\n";
    await db.from("helm_requests").update({
      mode: "combined",
      ...(useImported ? {} : { supplier_raw: r.supplier_raw ? `${r.supplier_raw}${sep}${text}` : text }),
      updated_at: new Date().toISOString(),
    }).eq("id", id);

    return NextResponse.json({
      ok: true,
      added: fresh.length,
      names: fresh.map((y) => String(y?.vessel_name?.value ?? "")),
      reconciliation: result.reconciliation ?? null,
      total: (extraction.yachts as unknown[]).length,
      extraction,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
