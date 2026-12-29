// @ts-nocheck
import { NextResponse } from "next/server";
import { refreshLighthouse } from "@/lib/lighthouse-act";

// The Lighthouse background refresher. GET /api/lighthouse always
// answers instantly from the stored snapshot (George 29/8: "τα
// τραβάει ΜΙΑ φορά, τα έχει και έτοιμα"); when that snapshot is
// stale the dashboard fires THIS endpoint without waiting on it, the
// recompute happens here off George's critical path, and the next
// poll picks up the fresh truth. A 90s latch stops overlapping
// dashboards from paying for duplicate recomputes.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(request) {
  const { requireUser } = await import("@/lib/require-user");
  const denied = await requireUser(request);
  if (denied) return denied;
  return NextResponse.json(await refreshLighthouse());
}
