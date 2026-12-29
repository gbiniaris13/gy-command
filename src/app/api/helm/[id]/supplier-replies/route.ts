// GET /api/helm/:id/supplier-replies — every supplier reply that belongs to
// THIS request, matched automatically (2026-07-17, George: "με δυσκολεύει
// πάρα πολύ να βρω ποιο mail πάει πού").
//
// Two matchers, merged:
//   1. The Gmail THREADS bound at inquiry-send time
//      (extraction.supplier_threads — one per recipient).
//   2. A Ref-code sweep: any OTHER inbox mail whose subject carries this
//      request's GYddmmyyhhmm code (covers the supplier who starts a fresh
//      email instead of replying).
// Inbound messages only (our own SENT are filtered out). Each message is
// flagged `imported` when its [gmail:<id>] marker already sits in
// supplier_raw, so the panel shows what is new at a glance.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actSupplierReplies } from "@/lib/helm/supplier-replies-act";

export const runtime = "nodejs";
export const maxDuration = 60;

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

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actSupplierReplies(id);
}
