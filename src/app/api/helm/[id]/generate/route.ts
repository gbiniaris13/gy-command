// POST /api/helm/:id/generate — called only AFTER George confirms the
// numbers on the review screen. Deterministic compute -> AI compose copy
// -> build proposal_json -> render PDF -> upload to Supabase Storage ->
// draft the email. Server-side STOP guard (defense in depth): refuses to
// generate if no charter fee and no "plus extras" was confirmed.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actGenerate } from "@/lib/helm/generate-act";

export const runtime = "nodejs";
// Combined mode composes copy for N yachts + the intro letter before rendering,
// so allow more headroom than a single proposal.
export const maxDuration = 120;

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
  return actGenerate(id, await req.json().catch(() => null));
}
