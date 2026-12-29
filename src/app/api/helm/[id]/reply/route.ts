// POST /api/helm/:id/reply — respond to an incoming client/agent reply.
//   { action: "generate" }   -> draft a reply that answers their latest message
//   { action: "send", body } -> send it as a reply IN THE SAME Gmail thread
// Same recipient + thread as the proposal. Voice adapts to the request type.
// NEVER auto-sends; the UI requires an explicit confirm.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actReply } from "@/lib/helm/reply-act";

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

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actReply(id, await req.json().catch(() => ({})));
}
