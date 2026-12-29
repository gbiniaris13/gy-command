// /api/helm/:id/booking-docs/:docId
//   GET    -> streams the private file to the dashboard (never a public URL)
//   DELETE -> removes it from the bucket and from the booking. The Drive copy
//             is George's own archive and is deliberately left alone.

import { requireUser } from "@/lib/require-user";
import { openBookingDoc, removeBookingDoc } from "@/lib/helm/booking-docs-act";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string; docId: string }> }) {
  const denied = await requireUser(request);
  if (denied) return denied;
  const { id, docId } = await ctx.params;
  return openBookingDoc(id, docId);
}

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string; docId: string }> }) {
  const denied = await requireUser(request);
  if (denied) return denied;
  const { id, docId } = await ctx.params;
  return removeBookingDoc(id, docId);
}
