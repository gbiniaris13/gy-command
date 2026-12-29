// @ts-nocheck
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { actLighthouse, lighthouseView } from "@/lib/lighthouse-act";

// The Lighthouse API. GET = everything the dashboard needs. POST =
// George's actions: save a date, add a custom occasion, mark a
// greeting as sent (which also writes the CRM timeline). What they do
// lives in lib/lighthouse-act.ts, shared with George's own app.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function GET(request) {
  // Local read-only preview (same switch as /api/aftersales): only on
  // localhost with DEV_LAYOUT_PREVIEW=1, never true in production.
  const localPreview = new URL(request.url).hostname === "localhost" && process.env.DEV_LAYOUT_PREVIEW === "1";
  const denied = localPreview ? null : await requireUser(request);
  if (denied) return denied;
  return NextResponse.json(await lighthouseView(new URL(request.url).searchParams.get("fresh") === "1"));
}

export async function POST(request) {
  const denied = await requireUser(request);
  if (denied) return denied;
  return actLighthouse(await request.json());
}
