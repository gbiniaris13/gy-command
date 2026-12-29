// POST /api/helm/:id/agency-inquiry — broker-to-supplier inquiry to the central
// agency. Two actions:
//   { action: "generate" }            -> compose an editable draft (no send, no write)
//   { action: "send", subject, body } -> send to central_agency_email via Gmail, log it
// Full George Yachts identity (NOT white-label, NOT the client proposal). The end
// client is kept anonymous to the supplier. NEVER auto-sends: the UI requires an
// explicit confirm, and this route only sends on action "send".

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actAgencyInquiry } from "@/lib/helm/agency-inquiry-act";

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
  return actAgencyInquiry(id, await req.json().catch(() => ({})));
}
