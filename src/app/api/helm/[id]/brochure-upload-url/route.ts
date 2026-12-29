// POST /api/helm/:id/brochure-upload-url — admin-gated. Mints a one-time signed
// UPLOAD URL so the BROWSER can put a large brochure PDF straight into our
// Supabase storage, bypassing Vercel's ~4.5MB serverless request-body cap.
// The client then calls upload-media { action: "finalize-brochure", path } to
// mint the long-lived signed download URL and save it on the request.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actBrochureUploadUrl } from "@/lib/helm/media-act";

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

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const email = await adminEmail();
  if (!email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actBrochureUploadUrl(id, await req.json().catch(() => null));
}
