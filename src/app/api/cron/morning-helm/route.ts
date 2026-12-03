// GEORGE'S MORNING HELM (3/12/2026). One route, three moments, all Athens time:
//   08:00-08:24  prepare draft texts in the cards (nothing is sent)
//   08:30        the morning email to George
//   18:00        what is still open today
// vercel.json fires it at both UTC hours of each moment, and the Athens clock
// decides, so summer and winter time need no change. ?preview=morning|evening
// returns the email as a page, sends and saves nothing.
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { observeCron } from "@/lib/cron-observer";
import { buildMail, prepareDrafts, sendSlot } from "@/lib/helm/morning";
import { slotFor } from "@/lib/helm/morning/rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  const preview = new URL(req.url).searchParams.get("preview");
  if (preview === "morning" || preview === "evening") {
    const m = await buildMail(preview);
    return new NextResponse(m.html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const slot = slotFor(Date.now());
  if (!slot) return NextResponse.json({ ok: true, skipped: "not this hour in Athens" });
  return observeCron(`morning-helm-${slot}`, async () => {
    if (slot === "draft") return NextResponse.json({ ok: true, ...(await prepareDrafts()) });
    const r = await sendSlot(slot);
    return NextResponse.json({ ok: r.sent || !!r.skipped, ...r }, { status: r.sent || r.skipped ? 200 : 500 });
  });
}
