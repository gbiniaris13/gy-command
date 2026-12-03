// GET  /api/helm/morning          the list as last emailed, minus what is done
// GET  /api/helm/morning?live=1   built again now
// POST /api/helm/morning          { key, sig, snooze } -> "Έγινε"; a call is
//                                 also written on the card as a note
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { addNote } from "@/lib/helm-admin";
import { buildList } from "@/lib/helm/morning";
import { isDone } from "@/lib/helm/morning/rules";
import { loadDone, loadLast, saveDone, saveLast } from "@/lib/helm/morning/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  try {
    if (new URL(req.url).searchParams.get("live") === "1") {
      const b = await buildList();
      const at = new Date(b.now).toISOString();
      await saveLast({ at, items: b.items });
      return NextResponse.json({ ok: true, at, items: b.items });
    }
    const last = await loadLast();
    const done = await loadDone();
    return NextResponse.json({ ok: true, at: last?.at ?? null, items: (last?.items ?? []).filter((i) => !isDone(i, done, Date.now())) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => ({}))) as { key?: unknown; sig?: unknown };
  if (typeof b.key !== "string" || typeof b.sig !== "string" || b.key.length > 200 || b.sig.length > 2000) return NextResponse.json({ error: "bad-request" }, { status: 400 });
  // Only an item that is really on the list can be ticked.
  const item = (await loadLast())?.items.find((i) => i.key === b.key && i.sig === b.sig);
  if (!item) return NextResponse.json({ error: "not-on-the-list" }, { status: 404 });
  const already = isDone(item, await loadDone(), Date.now());
  await saveDone({ [item.key]: { sig: item.sig, at: new Date().toISOString() } });
  if (item.section === "call" && !already) await addNote(item.requestId, "[Call] Έγινε, από το Morning Helm.");
  return NextResponse.json({ ok: true });
}
