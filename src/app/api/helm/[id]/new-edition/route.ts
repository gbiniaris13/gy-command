// POST /api/helm/:id/new-edition — the SECOND (third, …) edition for the
// same client, on the same card (George, 18 October 2026: "θέλω να μπορώ να
// του στείλω και ένα δεύτερο edition, updated, στην ίδια καρτέλα").
//
// The conversation moved on: the client no longer wants catamarans, or a
// different supplier answered with better boats. George pastes the new
// supplier email and chooses:
//   keep = false  → a FRESH edition: the new yachts replace the old cards
//   keep = true   → the new yachts are ADDED to the current cards
//
// Either way the edition number goes up (extraction.edition_no), the previous
// edition is remembered in extraction.edition_history (what was sent, when,
// which yachts, which PDF), the supplier text is appended to supplier_raw, and
// NOTHING else on the card moves: the client, the brief, the follow-up plan,
// the thread, the short link. The client keeps the SAME link
// (edition.georgeyachts.com/<surname>-<code>): after George reviews the numbers
// and presses Generate, that link shows the new edition, and Send goes out in
// the same Gmail thread as an update.
//
// A fresh edition also clears combined_media: the Salon photos are keyed by
// card index, and index 0 of the old edition is not index 0 of the new one.
// Generate refills them from the Fleet Book / fleet photos as usual.

import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { actNewEdition } from "@/lib/helm/new-edition-act";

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
  return actNewEdition(id, await req.json().catch(() => ({})));
}
