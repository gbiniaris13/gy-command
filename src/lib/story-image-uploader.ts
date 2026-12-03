// Story-image composer + uploader.
//
// Meta's Content Publishing API silently rejects dynamic Edge URLs
// for STORIES (it expects a static image asset). To make our composed
// "photo + URL banner" image acceptable we:
//
//   1. Server-side fetch the rendered PNG from /api/og/story-image
//   2. Upload it to a public Supabase Storage bucket (free 1 GB tier)
//   3. Return the storage public URL — Meta accepts that fine
//
// The bucket auto-cleans entries older than 2 days because stories
// only need to exist for 24h; nothing here grows unboundedly.
// 2026-12-03 (George): 7 days became 2. Meta reads the picture once, at
// publishing time, and the bucket held 111 MB of the free 1 GB.

import { createServiceClient } from "@/lib/supabase-server";

const BUCKET = "story-composites";

async function ensureBucket(sb: any): Promise<void> {
  try {
    const { data: list } = await sb.storage.listBuckets();
    if (!Array.isArray(list)) return;
    if (list.some((b: any) => b?.name === BUCKET)) return;
    await sb.storage.createBucket(BUCKET, { public: true });
  } catch {
    // Best-effort — if listBuckets/create fails we still try upload;
    // worst case the upload returns an explicit error to the caller.
  }
}

/**
 * Generate the composed story image (photo + URL banner) and upload
 * it to Supabase Storage. Returns the public URL of the uploaded PNG.
 *
 * If anything fails (OG render error, upload error, missing storage)
 * returns the raw input `photoUrl` so the caller can fall back to
 * the un-overlaid photo and still publish the story.
 */
export async function composeAndUploadStoryImage(args: {
  photoUrl: string;
  displayUrl: string;
  eyebrow: string;
  title?: string;
  subtitle?: string;
  /** "none" drops the link glyph before the main line (used when it is not an address). */
  icon?: "link" | "none";
  appBaseUrl: string;
}): Promise<string> {
  const { photoUrl, displayUrl, eyebrow, title, subtitle, icon, appBaseUrl } = args;

  // Step 1 — render the composed image via our OG endpoint.
  const ogUrl =
    `${appBaseUrl}/api/og/story-image` +
    `?photo=${encodeURIComponent(photoUrl)}` +
    `&url=${encodeURIComponent(displayUrl)}` +
    `&eyebrow=${encodeURIComponent(eyebrow)}` +
    (title ? `&title=${encodeURIComponent(title)}` : "") +
    (subtitle ? `&subtitle=${encodeURIComponent(subtitle)}` : "") +
    (icon === "none" ? "&icon=none" : "");

  // 2026-08-01 — retry once. The 10:00 cron was hitting the 25s abort on a
  // COLD OG lambda (Satori render + Sanity photo fetch on first invocation)
  // and shipping banner-less stories on the graceful fallback below. The
  // first attempt's real job is warming the lambda; the second lands on a
  // warm one and renders in a couple of seconds. Budgets are 20s + 20s so
  // the worst case stays well inside the cron's 60s Edge proxy ceiling
  // with room for the Supabase upload and the publish call after us.
  let bytes: Uint8Array | null = null;
  for (let attempt = 1; attempt <= 2 && !bytes; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      let res: Response;
      try {
        res = await fetch(ogUrl, { cache: "no-store", signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        console.error(`[story-image-uploader] OG fetch failed (attempt ${attempt})`, res.status);
        continue;
      }
      const ab = await res.arrayBuffer();
      const candidate = new Uint8Array(ab);
      // Only a real PNG is worth uploading: 0x89 "PNG".
      const isPng =
        candidate.byteLength > 1000 &&
        candidate[0] === 0x89 && candidate[1] === 0x50 && candidate[2] === 0x4e && candidate[3] === 0x47;
      if (isPng) bytes = candidate;
      else console.error(`[story-image-uploader] OG returned no PNG (attempt ${attempt}), ${candidate.byteLength} bytes`);
    } catch (e) {
      console.error(`[story-image-uploader] OG fetch threw (attempt ${attempt}):`, e);
    }
  }
  // Both attempts spent: ship the raw photo rather than no story at all.
  if (!bytes || bytes.byteLength === 0) return photoUrl;

  // Step 2 — upload to Supabase Storage and resolve public URL.
  try {
    const sb = createServiceClient();
    await ensureBucket(sb);

    const today = new Date().toISOString().slice(0, 10);
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const storagePath = `${today}/${stamp}.png`;

    const { error: uploadErr } = await sb.storage
      .from(BUCKET)
      .upload(storagePath, bytes, {
        contentType: "image/png",
        upsert: false,
      });

    if (uploadErr) {
      console.error("[story-image-uploader] upload failed:", uploadErr.message);
      return photoUrl;
    }

    const { data: publicData } = sb.storage.from(BUCKET).getPublicUrl(storagePath);
    return publicData?.publicUrl || photoUrl;
  } catch (e) {
    console.error("[story-image-uploader] upload threw:", e);
    return photoUrl;
  }
}

/**
 * Best-effort cleanup — delete any composite older than 2 days.
 * Called opportunistically by the IG stories cron so the bucket
 * never grows past a few MB. Failures are silent.
 */
export async function pruneOldStoryComposites(): Promise<void> {
  try {
    const sb = createServiceClient();
    const cutoff = new Date(Date.now() - 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    // List recent date folders and delete files in any folder dated
    // before the cutoff.
    const { data: folders } = await sb.storage
      .from(BUCKET)
      .list("", { limit: 100, sortBy: { column: "name", order: "asc" } });
    if (!Array.isArray(folders)) return;
    for (const folder of folders) {
      if (!folder?.name) continue;
      if (folder.name >= cutoff) continue;
      const { data: files } = await sb.storage
        .from(BUCKET)
        .list(folder.name, { limit: 100 });
      if (!Array.isArray(files) || files.length === 0) continue;
      const paths = files.map((f: any) => `${folder.name}/${f.name}`);
      await sb.storage.from(BUCKET).remove(paths).catch(() => {});
    }
  } catch {
    // ignore
  }
}
