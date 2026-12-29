// /api/hooks/app-logbook
//
// The Logbook in George's own app, the Command Center (2026-12-29): the same
// stored numbers as the Logbook's page, read with the same code. The app adds
// them up by the page's own rules, so the two always say the same.
//
//   POST { move, … }:
//     book    everything the page opens with, as it is stored, at once.
//             `stale`: the Google numbers are old enough to be read again
//     fresh   the same, after the Google numbers were read again, exactly as
//             when the page is opened. It may take a while
//     day     { date } the full record of one day
//
// Nothing here is sent to anybody.

import { NextRequest } from "next/server";
import { answer, day, refusal } from "@/lib/app-door";
import { googleIsOld, loadLogbook, readDay } from "@/lib/logbook";
import { readClean } from "@/lib/logbookClean";
import { ENGAGED_CHANGED_FROM, INFLATED_SPANS } from "@/lib/logbookMarks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // Search Console, when it is read again

const MAX_BODY = 2000;
const bad = () => answer({ error: "bad_request" }, 400);
const again = () => answer({ error: "try_again" }, 502);

async function book(fresh: boolean) {
  const [data, clean] = await Promise.all([loadLogbook({ google: fresh }), readClean()]);
  const { index, gsc, queries, seo, latest, dr, usPage1 } = data;
  // A database that did not answer looks the same as an empty Logbook. The app
  // keeps what it has rather than show nothing.
  if (!index || !Object.keys(index.days ?? {}).length || !gsc) return again();
  return answer({
    ok: true,
    book: {
      at: index.updated_at,
      googleAt: gsc.updated_at,
      googleFinal: gsc.final_through,
      stale: googleIsOld(gsc),
      days: index.days,
      months: index.months ?? {},
      google: gsc.days,
      queries,
      seo,
      dr: dr?.readings ?? [],
      usPage1: usPage1?.readings ?? [],
      clean,
      latest,
      engagedFrom: ENGAGED_CHANGED_FROM,
      inflated: INFLATED_SPANS,
    },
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
    if (asked.move === "book") return await book(false);
    if (asked.move === "fresh") return await book(true);
    if (asked.move !== "day") return bad();
    const date = day(asked.date);
    if (!date) return bad();
    const found = await readDay(date);
    return found ? answer({ ok: true, day: found }) : answer({ ok: false, why: "missing" });
  } catch {
    return again();
  }
}
