// GET /api/helm/:id/prepared-draft — the follow-up text the Morning Helm left
// ready, only while nothing has been said since it was written. Read only.
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { readyDraft } from "@/lib/helm/morning/ready";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    const ready = await readyDraft(id);
    if (ready === "not-found") return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ ok: true, draft: ready.draft });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
