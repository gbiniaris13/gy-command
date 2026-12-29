// POST /api/helm/:id/gmail-import — George-driven Gmail import for The Helm.
//
// George's spec (2026-07-15): he does NOT want the system reading all his
// mail. He points at specific emails per request ("διάβασε αυτό το mail,
// αυτό και αυτό") — so everything here runs ONLY on his click, over ONLY
// the messages he ticks. Email bodies are appended to supplier_raw verbatim
// (zero AI calls); PDF brochures are stored in our bucket and read with ONE
// Gemini call each (free tier), their key facts appended as text so the
// existing Extract flow picks them up unchanged.
//
// Actions:
//   { action: "thread" }                      → list this request's Gmail thread
//   { action: "search", q }                   → gmail search, max 20 results
//   { action: "import", messageIds, readBrochures } → append bodies (+ brochures)

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actGmailImport } from "@/lib/helm/gmail-import-act";

export const runtime = "nodejs";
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
  return actGmailImport(id, await req.json().catch(() => ({})), email);
}
