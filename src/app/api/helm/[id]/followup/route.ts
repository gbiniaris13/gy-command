// POST /api/helm/:id/followup — follow up on a proposal already sent.
//   { action: "generate" }        -> compose an editable follow-up draft (no send)
//   { action: "send", body }      -> send it as a reply IN THE SAME Gmail thread
// Goes to the same recipient as the original proposal (the client, or the travel
// agent), threaded so it reads as a natural follow-up. Voice adapts to the
// request type (direct client vs travel agent). NEVER auto-sends - the UI requires
// an explicit confirm and this route only sends on action "send". No new DB
// columns: the follow-up number is derived by counting prior logged follow-ups.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actFollowup } from "@/lib/helm/followup/act";

export const runtime = "nodejs";
export const maxDuration = 180; // Generate reads every thread, then the model may need a second pass (seen up to ~100 s)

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
  return actFollowup(id, await req.json().catch(() => ({})));
}
