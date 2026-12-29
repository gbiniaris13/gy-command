// POST /api/helm/:id/whatsapp — { action: "generate" } -> a short WhatsApp nudge
// text (George WhatsApps the client/agent after emailing the proposal). Returns
// plain text only; the UI offers Copy + an "Open WhatsApp" wa.me link. No send.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actWhatsApp } from "@/lib/helm/whatsapp-act";

export const runtime = "nodejs";
export const maxDuration = 30;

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
  return actWhatsApp(id, await req.json().catch(() => ({})));
}
