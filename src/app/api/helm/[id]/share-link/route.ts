// POST /api/helm/:id/share-link — a time-limited link to the proposal PDF plus
// a ready-to-send WhatsApp message, for sharing by WhatsApp or manually.
// Admin-gated. White-label aware:
//   • direct_client → George-voice message to the client
//   • travel_agent  → B2B note (George → the agent) pointing at the
//     white-labeled PDF the agent forwards to their own client.
// The PDF itself is already white-labeled for travel_agent (unchanged), and the
// signed URL filename is the neutral request id — no George identity leaks.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actShareLink } from "@/lib/helm/share-link-act";

export const runtime = "nodejs";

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

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actShareLink(id);
}
