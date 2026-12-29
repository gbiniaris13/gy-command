// GET  /api/helm/morning          the list as last emailed, minus what is done
// GET  /api/helm/morning?live=1   built again now
// POST /api/helm/morning          { key, sig, snooze } -> "Έγινε"; a call is
//                                 also written on the card as a note
import { requireUser } from "@/lib/require-user";
import { actMorning, actMorningDone } from "@/lib/helm/morning-act";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  return actMorning(new URL(req.url).searchParams.get("live") === "1");
}

export async function POST(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  return actMorningDone((await req.json().catch(() => ({}))) as { key?: unknown; sig?: unknown });
}
