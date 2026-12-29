// /api/helm/:id/booking-docs — the papers of a booking (2026-09-24).
//
// POST multipart { file, type }  -> stores the file in the PRIVATE bucket
//                                   booking-documents, records it on
//                                   extraction->booking.documents, and mirrors
//                                   it to Google Drive when the scope exists.
// GET                            -> { documents }
//
// Vercel caps a request body around 4.5 MB, so the browser is told the limit
// before it tries (the 5.4 MB contract of 29/8 never arrived and looked
// "empty"); PDFs above that are compressed on the client first.

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { getRequestLight } from "@/lib/helm-admin";
import { readBooking } from "@/lib/helm/booking";
import { addBookingDoc } from "@/lib/helm/booking-docs-act";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const r = await getRequestLight(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  return NextResponse.json({ documents: readBooking(r.extraction).documents });
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  return addBookingDoc(request, id);
}
