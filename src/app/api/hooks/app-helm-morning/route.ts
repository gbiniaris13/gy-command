// /api/hooks/app-helm-morning
//
// The Morning Helm in George's own app, the Command Center (2026-12-29): the
// day's list, as it was emailed to him. The same code as the page in the
// browser.
//
//   POST { move, … }:
//     read    the list as last emailed, minus what is done
//     fresh   built again now, from Gmail and WhatsApp. About a minute
//     done    { key, sig } "Έγινε". A call is also noted on the request
//
// Nothing here sends anything to anybody.

import { NextRequest, type NextResponse } from "next/server";
import { answer, line, moment, refusal } from "@/lib/app-door";
import { actMorning, actMorningDone } from "@/lib/helm/morning-act";
import { SECTIONS, type Item } from "@/lib/helm/morning/rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // as on the Helm's page

const MAX_BODY = 8000;
const bad = () => answer({ error: "bad_request" }, 400);

async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Record<string, unknown> }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

async function list(live: boolean, more: Record<string, unknown> = {}) {
  const { status, said } = await ran(actMorning(live));
  if (status !== 200) return answer({ error: "try_again" }, 502);
  const items = (said.items ?? []) as Item[];
  return answer({
    ok: true,
    at: moment(said.at),
    items: SECTIONS.flatMap((s) => items.filter((i) => i.section === s)).map((i) => ({
      key: i.key, sig: i.sig, section: i.section, ref: i.requestId,
      client: line(i.client, 200) ?? "", number: line(i.ref, 40),
      why: line(i.why, 600) ?? "", action: line(i.action, 600) ?? "",
      clientTime: line(i.clientTime, 120), note: line(i.note, 600),
      talking: (i.talking ?? []).flatMap((t) => line(t, 400) ?? []),
      draft: !!i.draft, late: !!i.late,
    })),
    ...more,
  });
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  let asked: Record<string, unknown>;
  try {
    const raw = await req.text();
    const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
    asked = body as Record<string, unknown>;
  } catch {
    return bad();
  }
  try {
    if (asked.move === "read") return await list(false);
    if (asked.move === "fresh") return await list(true);
    if (asked.move !== "done") return bad();
    const { status } = await ran(actMorningDone(asked));
    if (status === 400) return bad();
    // Built again meanwhile: nothing was ticked, and this is the list now.
    return await list(false, status === 200 ? {} : { ok: false, why: "changed" });
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
