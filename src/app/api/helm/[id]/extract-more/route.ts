// POST /api/helm/:id/extract-more — a SECOND (or third) supplier replied later
// with more yachts. Extracts yachts from ONLY the pasted text and APPENDS them
// to the existing extraction, so the broker's finished work on the earlier
// yachts (confirmed prices, photos, brochures — all keyed by index) stays
// untouched: existing indexes never move, new yachts take the next indexes.
// Also appends the pasted text to supplier_raw so the record keeps the full
// supplier history. Combined mode only. Nothing is computed or sent here.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actExtractMore } from "@/lib/helm/extract-act";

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
  return actExtractMore(id, await req.json().catch(() => ({})));
}
