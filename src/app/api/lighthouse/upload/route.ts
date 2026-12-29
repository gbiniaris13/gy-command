// @ts-nocheck
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { BUCKET, keepPaper, sb } from "@/lib/lighthouse-papers";

// The private box of the Lighthouse: lib/lighthouse-papers.ts, shared with
// George's own app. No public URLs, service-role access only.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(request) {
  const denied = await requireUser(request);
  if (denied) return denied;
  return keepPaper(await request.formData());
}

export async function GET(request) {
  const denied = await requireUser(request);
  if (denied) return denied;
  // List the box, grouped by person folder.
  const { url, key } = sb();
  const res = await fetch(`${url}/storage/v1/object/list/${BUCKET}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ prefix: "", limit: 500, sortBy: { column: "created_at", order: "desc" } }),
  });
  if (!res.ok) return NextResponse.json({ files: [] });
  const rows = await res.json();
  return NextResponse.json({ files: rows });
}
