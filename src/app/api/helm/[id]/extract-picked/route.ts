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
import { actExtractPicked } from "@/lib/helm/extract-act";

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

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actExtractPicked(id, await req.json().catch(() => ({})));
}
