// src/lib/helm/media-act.ts
// 2026-12-29: moved out of the routes upload-media, brochure-upload-url and video-upload-sign
// unchanged, so that the page in the browser and George's own app do the
// very same thing. No sign-in is checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { addVesselPhoto, removeVesselPhoto, setBrochureUrl, setCombinedMedia, appendCombinedExtraUrl, removeCombinedExtraUrl } from "@/lib/helm-admin";
import { isCloudinaryConfigured, uploadToCloudinary, signVideoUpload } from "@/lib/helm/cloudinary";
import { uploadBrochurePdf, getSignedProposalUrl, uploadVesselImage, createBrochureUploadUrl, PROPOSALS_BUCKET } from "@/lib/helm/storage";
import { agencyDomainWarning } from "@/lib/helm/media";

// ---- file upload ----
export async function actMediaFile(id: string, form: FormData): Promise<NextResponse> {
  const file = form.get("file");
  const kind = String(form.get("kind") || "photo");
  // Combined multi-yacht: a per-yacht photo/brochure is tagged with its index.
  const rawIdx = form.get("yacht_index");
  const yachtIndex = rawIdx !== null && rawIdx !== "" ? Number(rawIdx) : null;
  if (!(file instanceof File)) return NextResponse.json({ error: "no file" }, { status: 400 });

  const buf = Buffer.from(await file.arrayBuffer());
  const isPdf = (file.type || "").toLowerCase() === "application/pdf" || /\.pdf$/i.test(file.name || "");

  // BROCHURE PDFs → OUR OWN Supabase storage, INDEPENDENT of Cloudinary.
  // Cloudinary accounts block PDF delivery behind a console security toggle, so
  // hosting the PDF ourselves makes the brochure button "just work" with zero
  // per-account setup (free, permanent signed link). Images stay on Cloudinary
  // below — they deliver fine and keep web-optimization.
  if (isPdf) {
    if (buf.length > 25 * 1024 * 1024) {
      return NextResponse.json({ error: `This PDF is ${(buf.length / 1024 / 1024).toFixed(1)}MB - the upload limit is 25MB. Compress it (macOS Preview: File > Export > Quartz Filter > Reduce File Size) and upload again.` }, { status: 400 });
    }
    try {
      const secureUrl = await uploadBrochurePdf(id, file.name || "brochure", buf);
      if (yachtIndex !== null && Number.isFinite(yachtIndex)) {
        const combined_media = await setCombinedMedia(id, yachtIndex, { brochure_url: secureUrl });
        return NextResponse.json({ ok: true, configured: true, kind: "brochure", yacht_index: yachtIndex, url: secureUrl, combined_media });
      }
      await setBrochureUrl(id, secureUrl);
      return NextResponse.json({ ok: true, configured: true, kind: "brochure", url: secureUrl });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  // IMAGES → Cloudinary when it is configured (on-the-fly resizing), otherwise
  // OUR OWN storage (2026-10-07). CLOUDINARY_URL is empty in production, and
  // the old branch here answered "not connected" and dropped every photo
  // George uploaded on a card. A photo upload must never save nothing.
  if (buf.length > 25 * 1024 * 1024) {
    return NextResponse.json({ error: `This image is ${(buf.length / 1024 / 1024).toFixed(1)}MB - the upload limit is 25MB. Export it smaller and upload again.` }, { status: 400 });
  }
  try {
    const secureUrl = isCloudinaryConfigured()
      ? await uploadToCloudinary(
          `data:${file.type || "application/octet-stream"};base64,${buf.toString("base64")}`,
          { folder: `helm/${id}`, resourceType: "auto" },
        )
      : await uploadVesselImage(id, file.name || "photo", buf, file.type || "image/jpeg");
    // Combined per-yacht media → combined_media[index], not the single-yacht arrays.
    if (yachtIndex !== null && Number.isFinite(yachtIndex)) {
      // kind "extra" appends to extra_urls (cap 8 - first 3 print in the PDF strip,
      // "brochure" and default "photo" behave exactly as before.
      const combined_media =
        kind === "extra"
          ? await appendCombinedExtraUrl(id, yachtIndex, secureUrl)
          : await setCombinedMedia(
              id,
              yachtIndex,
              kind === "brochure" ? { brochure_url: secureUrl } : { main_url: secureUrl },
            );
      return NextResponse.json({ ok: true, configured: true, kind, yacht_index: yachtIndex, url: secureUrl, combined_media });
    }
    if (kind === "brochure") {
      await setBrochureUrl(id, secureUrl);
      return NextResponse.json({ ok: true, configured: true, kind: "brochure", url: secureUrl });
    }
    const photos = await addVesselPhoto(id, { url: secureUrl, source: "upload" });
    return NextResponse.json({ ok: true, configured: true, kind: "photo", url: secureUrl, vessel_photos: photos });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function actMediaAction(id: string, body: Record<string, any> | null): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  // ---- JSON actions (links / remove) — no Cloudinary needed ----
  if (!body || typeof body !== "object" || !body.action) {
    return NextResponse.json({ error: "bad-json" }, { status: 400 });
  }
  try {
    switch (body.action) {
      case "add-photo-link": {
        if (!body.url) return NextResponse.json({ error: "url required" }, { status: 400 });
        // An image's source URL never appears in the client PDF (photos are
        // base64-embedded at render), so an agency-domain image link is safe;
        // we still surface a soft note for the operator.
        const photos = await addVesselPhoto(id, { url: String(body.url), source: "link" });
        return NextResponse.json({ ok: true, vessel_photos: photos, note: agencyDomainWarning(String(body.url)) });
      }
      case "remove-photo": {
        const photos = await removeVesselPhoto(id, String(body.url || ""));
        return NextResponse.json({ ok: true, vessel_photos: photos });
      }
      case "add-brochure-link": {
        if (!body.url) return NextResponse.json({ error: "url required" }, { status: 400 });
        await setBrochureUrl(id, String(body.url));
        // Warn if it's an agency domain — it will be withheld from the client PDF.
        return NextResponse.json({ ok: true, brochure_url: String(body.url), warning: agencyDomainWarning(String(body.url)) });
      }
      case "remove-brochure": {
        await setBrochureUrl(id, null);
        return NextResponse.json({ ok: true, brochure_url: null });
      }
      // Finalize a browser DIRECT upload: the large brochure PDF is already in
      // storage at `path` (uploaded via a signed upload URL, bypassing the
      // ~4.5MB serverless cap). Mint a 5-year signed download URL and save it.
      case "finalize-brochure": {
        const path = String(body.path || "");
        if (!path.startsWith(`brochures/${id}/`)) {
          return NextResponse.json({ error: "invalid path" }, { status: 400 });
        }
        const url = await getSignedProposalUrl(path, 5 * 365 * 24 * 3600);
        const yi = Number(body.yacht_index);
        if (body.yacht_index !== undefined && body.yacht_index !== null && Number.isFinite(yi)) {
          const combined_media = await setCombinedMedia(id, yi, { brochure_url: url });
          return NextResponse.json({ ok: true, combined_media, url });
        }
        await setBrochureUrl(id, url);
        return NextResponse.json({ ok: true, brochure_url: url, url });
      }
      // ---- combined multi-yacht per-yacht media (by index) ----
      case "add-combined-extra": {
        const idx = Number(body.index);
        if (!Number.isFinite(idx) || typeof body.url !== "string" || !body.url.trim()) {
          return NextResponse.json({ error: "index and url required" }, { status: 400 });
        }
        const combined_media = await appendCombinedExtraUrl(id, idx, String(body.url));
        return NextResponse.json({ ok: true, combined_media });
      }
      case "remove-combined-extra": {
        const idx = Number(body.index);
        if (!Number.isFinite(idx) || typeof body.url !== "string") {
          return NextResponse.json({ error: "index and url required" }, { status: 400 });
        }
        const combined_media = await removeCombinedExtraUrl(id, idx, String(body.url));
        return NextResponse.json({ ok: true, combined_media });
      }
      case "set-combined-link": {
        const idx = Number(body.index);
        const field = body.field === "brochure_url" ? "brochure_url" : "main_url";
        if (!Number.isFinite(idx) || !body.url) return NextResponse.json({ error: "index + url required" }, { status: 400 });
        const combined_media = await setCombinedMedia(id, idx, { [field]: String(body.url) });
        const note = field === "brochure_url" ? agencyDomainWarning(String(body.url)) : undefined;
        return NextResponse.json({ ok: true, combined_media, note });
      }
      case "remove-combined": {
        const idx = Number(body.index);
        const field = body.field === "brochure_url" ? "brochure_url" : "main_url";
        if (!Number.isFinite(idx)) return NextResponse.json({ error: "index required" }, { status: 400 });
        const combined_media = await setCombinedMedia(id, idx, { [field]: null });
        return NextResponse.json({ ok: true, combined_media });
      }
      default:
        return NextResponse.json({ error: "unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function actBrochureUploadUrl(id: string, body: Record<string, any> | null): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!body || typeof body !== "object" || !body.filename) {
    return NextResponse.json({ error: "filename required" }, { status: 400 });
  }
  try {
    const { path, token } = await createBrochureUploadUrl(id, String(body.filename));
    return NextResponse.json({ ok: true, path, token, bucket: PROPOSALS_BUCKET });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function actVideoUploadSign(id: string): Promise<NextResponse> {
  if (!isCloudinaryConfigured()) {
    return NextResponse.json({ error: "Cloudinary is not configured - paste a YouTube/Loom link instead." }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, ...signVideoUpload(`helm/${id}/video`) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
