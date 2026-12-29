// /api/helm/:id/booking — the BOOKING on a won request (2026-09-24).
//
// GET  -> { booking, cabins, drive: { granted } }  the panel's data in one call
// POST -> { action: "save", ...fields }            vessel / owner house / payment / white label
//         { action: "link_cabin", cabin_id }       attach an existing Cabin
//         { action: "create_cabin" }               open a Cabin from the request
//         { action: "sync_drive" }                 retry the Drive mirror for every document
//         { action: "generate", chosen_yacht }     the two WON next-step drafts (unchanged)
//
// The owner house is INTERNAL and only ever comes back to this dashboard.
// Turning white label on or off flags the Lighthouse snapshot stale, because
// that switch decides whether a family is greeted at all.

import { requireUser } from "@/lib/require-user";
import { actBooking, bookingPanel } from "@/lib/helm/booking-act";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  return bookingPanel(id);
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  return actBooking(req, id);
}
