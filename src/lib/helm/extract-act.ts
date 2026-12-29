// src/lib/helm/extract-act.ts
// 2026-12-29: moved out of the routes extract, extract-more, extract-picked and scan-yachts
// unchanged, so that the page in the browser and George's own app do the
// very same thing. No sign-in is checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { getRequest, saveExtraction } from "@/lib/helm-admin";
import { applyDossiers } from "@/lib/helm/dossier";
import { extractSupplier, extractSupplierYachts, extractPickedYachts, scanSupplierYachts } from "@/lib/helm/extract";
import { yachtKey, detectYachtBlocks, detectHeaderLikeNames, anchorBlocks } from "@/lib/helm/supplier-parse";
import { createServiceClient } from "@/lib/supabase-server";

const EDITION_SEP = /\n?----- EDITION No\. \d+ [^\n]*-----\n?/g;
const IMPORTED_NOTE = /^\(edition No\. \d+ extracted from the emails imported above\)\s*/m;

/** The supplier text of the current edition. With no separator, all of it.
 *  An edition built "from the emails imported above" has only a note after
 *  its separator: its text is the imported blocks before it that are not part
 *  of an earlier edition, so fall back to the full record minus nothing. */
function currentEditionText(raw: string): string {
  const seps = [...raw.matchAll(EDITION_SEP)];
  if (!seps.length) return raw;
  const last = seps[seps.length - 1];
  const tail = raw.slice((last.index ?? 0) + last[0].length);
  if (IMPORTED_NOTE.test(tail) && !tail.replace(IMPORTED_NOTE, "").trim()) {
    // Built from imports: the previous edition's text ends at ITS separator.
    const prev = seps.length >= 2 ? seps[seps.length - 2] : null;
    const from = prev ? (prev.index ?? 0) + prev[0].length : 0;
    return raw.slice(from, last.index ?? 0);
  }
  return tail;
}

export async function actExtract(id: string): Promise<NextResponse> {
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (!r.supplier_raw || !String(r.supplier_raw).trim()) {
    return NextResponse.json({ error: "No supplier text on this request to extract from." }, { status: 400 });
  }

  // The charter dates pick the season tier and the area resolves a conditional
  // VAT, deterministically, inside the extractor (supplier-parse.ts).
  const rr = r as unknown as { dates_from?: string | null; dates_to?: string | null; area?: string | null; extraction?: unknown };
  const xctx = { dates_from: rr.dates_from ?? null, dates_to: rr.dates_to ?? null, area: rr.area ?? null };

  // A re-extract rebuilds the YACHT LIST. It must never erase the request's
  // history that also lives in the extraction JSON: the follow-up plan
  // (pipeline), magazine views (salon), opens, the imported supplier threads,
  // the owner's terms / charter type / white-label choice. Until 2026-09-09 a
  // re-extract replaced the whole column and silently wiped all of that.
  // featured_index is the one key dropped on purpose: it indexes the OLD card
  // order, and a stale pin put the wrong yacht on the cover.
  const keepRequestHistory = (fresh: object) => {
    const prev = (rr.extraction && typeof rr.extraction === "object") ? (rr.extraction as Record<string, unknown>) : {};
    const { featured_index: _staleCover, ...history } = prev;
    void _staleCover;
    return { ...history, ...fresh };
  };

  try {
    // Combined mode → extract EVERY yacht the supplier offered (array, each
    // with its own numbers + snippets + confidence + STOP flags). Single mode
    // → one yacht as before. NOTHING is computed here.
    if (r.mode === "combined") {
      // CombinedExtraction = { yachts, suggested_charter_type?, suggested_terms? }.
      // The panel pre-selects the auto-detected charter type + seeds the terms
      // editor from the suggestions (the owner confirms / edits / clears).
      // The Fleet Book fills type, spec line, crew and the Salon lists for any
      // yacht George has a folder for; the email keeps every number.
      // A card on its second (third…) edition: re-extract only the text of
      // the CURRENT edition, after the last EDITION separator. Until 19/10/2026
      // this re-read every edition and brought the old yachts back as duplicates.
      const fresh = await applyDossiers(await extractSupplierYachts(currentEditionText(r.supplier_raw), r.brief || undefined, xctx));
      // Reading the same text again is not a new offer: a yacht already on the
      // request keeps the day her card was first extracted.
      const before = (rr.extraction as { yachts?: { vessel_name?: { value?: unknown }; extracted_at?: string }[] } | null)?.yachts;
      for (const y of fresh.yachts) {
        const k = yachtKey(String(y.vessel_name?.value ?? ""));
        const old = k && Array.isArray(before) ? before.find((b) => yachtKey(String(b?.vessel_name?.value ?? "")) === k) : undefined;
        if (old?.extracted_at) y.extracted_at = old.extracted_at;
      }
      const extraction = keepRequestHistory(fresh);
      await saveExtraction(id, extraction);
      return NextResponse.json({ ok: true, extraction });
    }
    const fresh = await extractSupplier(r.supplier_raw, r.brief || undefined, xctx);
    const extraction = keepRequestHistory(fresh);
    await saveExtraction(id, extraction);
    return NextResponse.json({ ok: true, extraction });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function actExtractMore(id: string, body: Record<string, any>): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (r.mode !== "combined") {
    return NextResponse.json({ error: "Adding more yachts works on combined (multi-yacht) requests." }, { status: 400 });
  }

  const text = (body?.text ?? "").toString().trim();
  if (!text) return NextResponse.json({ error: "Paste the new supplier's email first." }, { status: 400 });

  try {
    // Extract ONLY from the new text — the earlier yachts are never re-extracted.
    // The returned envelope carries the new yachts (+ proposal-level suggestions);
    // we APPEND only the yachts and never disturb the existing cards/suggestions.
    const rr = r as unknown as { dates_from?: string | null; dates_to?: string | null; area?: string | null };
    const result = await extractSupplierYachts(text, r.brief || undefined, { dates_from: rr.dates_from ?? null, dates_to: rr.dates_to ?? null, area: rr.area ?? null });
    const added = (await applyDossiers({ yachts: result.yachts })).yachts;
    if (!added.length) {
      return NextResponse.json({ error: "No yachts found in the pasted text. Check it and try again." }, { status: 400 });
    }

    const ex = (r.extraction && typeof r.extraction === "object") ? r.extraction : {};
    const existing = Array.isArray(ex.yachts) ? ex.yachts : [];
    // Preserve the existing proposal-level suggestions / settings (charter type,
    // terms, white_label, featured_index, …) — only the yacht list grows.
    // reconciliation = the count check for THIS pasted text (the banner names
    // anything that did not come back).
    const extraction = { ...ex, yachts: [...existing, ...added], ...(result.reconciliation ? { reconciliation: result.reconciliation } : {}) };
    await saveExtraction(id, extraction);

    // Keep the full supplier history on the record (internal only).
    const db = createServiceClient();
    const sep = "\n\n----- ADDITIONAL SUPPLIER (added later) -----\n\n";
    await db
      .from("helm_requests")
      .update({
        supplier_raw: r.supplier_raw ? `${r.supplier_raw}${sep}${text}` : text,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    return NextResponse.json({ ok: true, added: added.length, total: extraction.yachts.length, extraction });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

const norm = (n: unknown) => String(n ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export async function actExtractPicked(id: string, body: Record<string, any>): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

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

export async function actScanYachts(id: string, body: Record<string, any>): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

  // useImported → scan the supplier email(s) already imported from Gmail (their
  // brochures are already transcribed into supplier_raw). Otherwise a fresh paste.
  const useImported = body?.useImported === true;
  const text = (useImported ? (r.supplier_raw ?? "") : (body?.text ?? "")).toString().trim();
  if (!text) {
    return NextResponse.json(
      { error: useImported ? "No supplier emails imported yet — import them from Gmail below first." : "Paste the supplier email first." },
      { status: 400 },
    );
  }

  try {
    const yachts = await scanSupplierYachts(text);
    if (!yachts.length) {
      return NextResponse.json({ error: "No yachts found in this email. Check the text and try again." }, { status: 400 });
    }
    return NextResponse.json({ ok: true, yachts });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
