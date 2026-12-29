// src/lib/helm/yachts-act.ts
// 2026-12-29: moved out of the route unchanged, so that the page in the browser and George's own app do the
// very same thing. No sign-in is checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { getRequest, updateRequest } from "@/lib/helm-admin";
import { getDossier, saveDossier, dossierFromRequestYacht } from "@/lib/helm/dossier";

export async function actYachts(id: string, body: Record<string, any> | null, email: string): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const action = body?.action;

  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ex: any = (r.extraction && typeof r.extraction === "object") ? r.extraction : {};
  const yachts: unknown[] = Array.isArray(ex.yachts) ? ex.yachts : [];
  const featured: number | null = typeof ex.featured_index === "number" ? ex.featured_index : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const media: Record<string, any> = (r.combined_media && typeof r.combined_media === "object") ? r.combined_media : {};

  if (action === "remove") {
    const idx = Number(body?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= yachts.length) {
      return NextResponse.json({ error: "bad index" }, { status: 400 });
    }
    const newYachts = yachts.filter((_, i) => i !== idx);
    // Remap index-keyed media: drop idx, shift everything above it down by one.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const newMedia: Record<string, any> = {};
    for (const k of Object.keys(media)) {
      const ki = Number(k);
      if (!Number.isInteger(ki)) continue;
      if (ki < idx) newMedia[String(ki)] = media[k];
      else if (ki > idx) newMedia[String(ki - 1)] = media[k];
      // ki === idx → dropped
    }
    let newFeatured = featured;
    if (featured !== null) {
      if (featured === idx) newFeatured = null;
      else if (featured > idx) newFeatured = featured - 1;
    }
    await updateRequest(id, {
      extraction: { ...ex, yachts: newYachts, featured_index: newFeatured },
      combined_media: newMedia,
    });
    return NextResponse.json({ ok: true, total: newYachts.length, featured_index: newFeatured });
  }

  // "Save to the Fleet Book" (2026-10-02): this card, as George reviewed it,
  // becomes (or refreshes) the yacht's folder. Price and dates stay behind.
  if (action === "save-dossier") {
    const idx = Number(body?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= yachts.length) {
      return NextResponse.json({ error: "bad index" }, { status: 400 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const y: any = yachts[idx] ?? {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const draftY: any = (r.review_draft as any)?.yachts?.[idx] ?? {};
    const name = String(draftY?.vessel?.name || y?.vessel_name?.value || "").trim();
    if (!name) return NextResponse.json({ error: "This yacht has no name yet." }, { status: 400 });
    try {
      const existing = await getDossier(name);
      const d = dossierFromRequestYacht({
        name,
        type: draftY?.vessel?.type || y?.vessel_type?.value || undefined,
        spec_line: draftY?.vessel?.spec_line || y?.spec_line?.value || undefined,
        manual_note: typeof draftY?.manual_note === "string" ? draftY.manual_note : undefined,
        content: y?.content && typeof y.content === "object" ? y.content : undefined,
        media: media[String(idx)] ?? undefined,
        existing,
        by: email,
      });
      const saved = await saveDossier(d, email);
      const newYachts = yachts.map((yy, i) => (i === idx ? { ...(yy as object), dossier_key: saved.key } : yy));
      await updateRequest(id, { extraction: { ...ex, yachts: newYachts } });
      return NextResponse.json({ ok: true, dossier: saved });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
  }

  if (action === "feature") {
    const idx = Number(body?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= yachts.length) {
      return NextResponse.json({ error: "bad index" }, { status: 400 });
    }
    await updateRequest(id, { extraction: { ...ex, featured_index: idx } });
    return NextResponse.json({ ok: true, featured_index: idx });
  }

  if (action === "unfeature") {
    await updateRequest(id, { extraction: { ...ex, featured_index: null } });
    return NextResponse.json({ ok: true, featured_index: null });
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
