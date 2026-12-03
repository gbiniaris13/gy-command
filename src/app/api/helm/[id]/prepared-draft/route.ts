// GET /api/helm/:id/prepared-draft — the follow-up text the Morning Helm left
// ready, only while nothing has been said since it was written. Read only.
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { getMessages, getRequestLight } from "@/lib/helm-admin";
import { loadPrepared } from "@/lib/helm/morning/state";
import { readGmailByAddress } from "@/lib/helm/followup/context";
import { readFollowupSettings } from "@/lib/helm/followup/settings";
import type { FollowUpResult } from "@/lib/helm/followup/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireUser(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    const p = await loadPrepared<FollowUpResult>(id);
    if (!p) return NextResponse.json({ ok: true, draft: null });
    const r = await getRequestLight(id);
    if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
    const settings = readFollowupSettings(r.extraction);
    const gm = await readGmailByAddress([r.client_email ?? "", ...(settings.extra_emails ?? [])], p.at, 10, { light: true });
    const spoken = gm.items.some((i) => i.ts > p.at) || (await getMessages(id)).some((m) => m.direction && m.created_at > p.at);
    if (!gm.ok || spoken) return NextResponse.json({ ok: true, draft: null });
    return NextResponse.json({ ok: true, draft: p.result });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
