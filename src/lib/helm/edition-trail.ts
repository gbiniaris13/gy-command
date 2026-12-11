// src/lib/helm/edition-trail.ts
// 2026-12-11 — every move a client makes inside an Edition, kept as rows.
//
// Where it lives: email_tracking_hits, like the email bookkeeping (see
// lib/email-tracking.ts recordMeta), so the live database needs no change:
//   token "ed:<request id>", kind "ed", verdict = the event, url = small JSON
//     { s: session id, d: browser id, p, l, y, s, d, n }
//   token "edition:sessions", kind "ed", verdict "start" | "reported",
//     url { r: request id, s: session id }   (an index the report job reads)
// Nothing that reads email_tracking_hits by kind or by an email token sees
// these: every existing reader asks for kind open/click/copy/msg/alert/seen/
// replied, or for an email's own token.
//
// The extraction.salon counters (views, dwell, hold...) are untouched and
// still written by /p/<token>/event exactly as before. This is an addition.

import { createServiceClient } from "@/lib/supabase-server";
import { deviceFromUa, emailGeorgeReport, ipWithPlace, placeFromHeaders } from "@/lib/email-tracking";
import { buildSessions, reportText, type TrailRow } from "@/lib/helm/edition-trail-build";

export const TRAIL_EVENTS = [
  "view", "pg", "pl", "away", "back", "photo", "zoom", "brochure", "video",
  "yacht", "hold", "wa", "cabin", "pdf", "hb",
] as const;
/** Events only the trail knows; the old counters never see them. */
export const TRAIL_ONLY = new Set(["pg", "pl", "away", "back", "photo", "zoom", "brochure", "video", "hb"]);

const INDEX_TOKEN = "edition:sessions";
const SESSION_GAP_MS = 30 * 60_000;
const HELM_BASE = "https://command.georgeyachts.com/dashboard/helm/";

const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "";
const num = (v: unknown, lo: number, hi: number): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : undefined;
};

/**
 * One move, one row. Never throws: the Edition must never feel it.
 * `body` is the beacon as the browser sent it.
 */
export async function logTrail(
  requestId: string,
  k: string,
  body: Record<string, unknown>,
  headers: Headers,
  ip: string | null,
): Promise<void> {
  try {
    if (!(TRAIL_EVENTS as readonly string[]).includes(k)) return;
    const sid = str(body.sid, 40);
    if (!sid) return; // a page loaded before this release: no session to put it in
    const data: Record<string, unknown> = { s: sid, d: str(body.dev, 40) };
    const p = /^[a-z]{2,12}$/.test(String(body.p ?? "")) ? String(body.p) : "";
    const l = str(body.l, 80);
    const y = str(body.y, 80);
    if (p) data.p = p;
    if (l) data.l = l;
    if (y) data.y = y;
    const secs = num(body.sec, 0, 6 * 3600);
    if (secs !== undefined && (k === "pl" || k === "back")) data.sec = secs;
    const depth = num(body.dp, 0, 100);
    if (depth !== undefined && k === "pl") data.dp = depth;
    const n = num(body.n, 0, 200);
    if (n !== undefined && k === "photo") data.n = n;
    const ts = num(body.ts, 0, 1e13);
    if (ts !== undefined) data.c = ts;

    const sb = createServiceClient();
    const ua = (headers.get("user-agent") || "").slice(0, 400);
    await sb.from("email_tracking_hits").insert({
      token: `ed:${requestId}`,
      kind: "ed",
      verdict: k,
      user_agent: ua,
      ip: ipWithPlace(ip, placeFromHeaders(headers)),
      url: JSON.stringify(data).slice(0, 800),
    });
    // The index the report job reads: every load, and the first move of a
    // session that began without a load (a tab left open, read again later).
    if (k === "view" || body.ns === 1) {
      await sb.from("email_tracking_hits").insert({
        token: INDEX_TOKEN,
        kind: "ed",
        verdict: "start",
        url: JSON.stringify({ r: requestId, s: sid }),
      });
    }
  } catch (e) {
    console.error("[edition-trail] log failed", e);
  }
}

type HitRow = { at: string; verdict: string; user_agent: string | null; ip: string | null; url: string | null };

function placeOf(ipField: string | null): string {
  const i = (ipField || "").indexOf(" | ");
  return i >= 0 ? (ipField || "").slice(i + 3) : "";
}

/** Every move on one request's Edition, oldest first. */
export async function readTrail(requestId: string): Promise<TrailRow[]> {
  const sb = createServiceClient();
  const out: TrailRow[] = [];
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await sb
      .from("email_tracking_hits")
      .select("at, verdict, user_agent, ip, url")
      .eq("token", `ed:${requestId}`)
      .eq("kind", "ed")
      .order("at", { ascending: true })
      .range(from, from + 999);
    if (error || !data) break;
    for (const h of data as HitRow[]) {
      let j: Record<string, unknown> = {};
      try { j = JSON.parse(h.url || "{}"); } catch { /* skip the payload */ }
      out.push({
        at: h.at,
        k: h.verdict,
        sid: typeof j.s === "string" ? j.s : "",
        dev: typeof j.d === "string" ? j.d : "",
        device: deviceFromUa(h.user_agent),
        place: placeOf(h.ip),
        p: typeof j.p === "string" ? j.p : undefined,
        l: typeof j.l === "string" ? j.l : undefined,
        y: typeof j.y === "string" ? j.y : undefined,
        s: typeof j.sec === "number" ? j.sec : undefined,
        d: typeof j.dp === "number" ? j.dp : undefined,
        n: typeof j.n === "number" ? j.n : undefined,
        c: typeof j.c === "number" ? j.c : undefined,
      });
    }
    if (data.length < 1000) break;
  }
  return out;
}

/** The Helm card's view: sessions + the raw rows (for totals). */
export async function trailFor(requestId: string): Promise<{ rows: TrailRow[]; sessions: ReturnType<typeof buildSessions> } | null> {
  try {
    const rows = await readTrail(requestId);
    if (!rows.length) return null;
    return { rows, sessions: buildSessions(rows) };
  } catch (e) {
    console.error("[edition-trail] read failed", e);
    return null;
  }
}

/**
 * The report email, once per session, when the client has been quiet for
 * 30 minutes. Called by the tracking-clean-sent cron (every 2 minutes);
 * stops before `deadline` (epoch ms). Never throws.
 */
export async function reportFinishedSessions(deadline: number): Promise<{ sent: number; failed: number }> {
  const tally = { sent: 0, failed: 0 };
  try {
    const sb = createServiceClient();
    const now = Date.now();
    const { data: starts, error: startsErr } = await sb
      .from("email_tracking_hits")
      .select("at, url")
      .eq("token", INDEX_TOKEN)
      .eq("kind", "ed")
      .eq("verdict", "start")
      .gte("at", new Date(now - 48 * 3600_000).toISOString())
      .lte("at", new Date(now - SESSION_GAP_MS).toISOString())
      .limit(1000);
    if (startsErr || !starts || !starts.length) return tally;

    const { data: done, error: doneErr } = await sb
      .from("email_tracking_hits")
      .select("url")
      .eq("token", INDEX_TOKEN)
      .eq("kind", "ed")
      .eq("verdict", "reported")
      .gte("at", new Date(now - 9 * 86400_000).toISOString())
      .limit(5000);
    // Without the list of what was already sent, send nothing: never a
    // burst of repeats because one read failed.
    if (doneErr || !done) return tally;
    const reported = new Set<string>();
    for (const d of done) {
      try { const j = JSON.parse(d.url || "{}"); reported.add(`${j.r}:${j.s}`); } catch { /* skip */ }
    }

    const due = new Map<string, Set<string>>();
    for (const st of starts) {
      let j: { r?: string; s?: string } = {};
      try { j = JSON.parse(st.url || "{}"); } catch { continue; }
      if (!j.r || !j.s || reported.has(`${j.r}:${j.s}`)) continue;
      const set = due.get(j.r) ?? new Set<string>();
      set.add(j.s);
      due.set(j.r, set);
    }

    for (const [requestId, sids] of due) {
      if (Date.now() > deadline - 10_000) break;
      const rows = await readTrail(requestId);
      const sessions = buildSessions(rows);
      const { data: req } = await sb
        .from("helm_requests")
        .select("client_name, client_surname, client_email")
        .eq("id", requestId)
        .maybeSingle();
      const client = req?.client_surname || req?.client_name || req?.client_email || "Client";
      for (const sid of sids) {
        if (Date.now() > deadline - 8000) break;
        const session = sessions.find((s) => s.sid === sid);
        if (!session) continue;
        if (Date.now() - Date.parse(session.end) < SESSION_GAP_MS) continue; // still reading
        // Claim it first: one email per session, never two. No claim, no email.
        const key = JSON.stringify({ r: requestId, s: sid });
        const { data: claim } = await sb
          .from("email_tracking_hits")
          .insert({ token: INDEX_TOKEN, kind: "ed", verdict: "reported", url: key })
          .select("id")
          .single();
        if (!claim?.id) continue;
        // Two runs at once (a manual run beside the scheduled one): the
        // earliest claim sends, the other steps back.
        const { data: claims } = await sb
          .from("email_tracking_hits")
          .select("id, at")
          .eq("token", INDEX_TOKEN)
          .eq("kind", "ed")
          .eq("verdict", "reported")
          .eq("url", key)
          .order("at", { ascending: true })
          .limit(5);
        if (claims && claims.length > 1 && claims[0].id !== claim.id) {
          await sb.from("email_tracking_hits").delete().eq("id", claim.id);
          continue;
        }
        const upTo = sessions.filter((s) => Date.parse(s.start) <= Date.parse(session.start));
        const { subject, body } = reportText({
          client,
          sessions: upTo,
          rows: rows.filter((r) => upTo.some((s) => s.sid === r.sid)),
          focus: sid,
          helmUrl: `${HELM_BASE}${requestId}`,
        });
        // Gmail has no time limit of its own; this job has 60 seconds.
        const ok = await Promise.race([
          emailGeorgeReport(subject, body),
          new Promise<boolean>((res) => setTimeout(() => res(false), 8000)),
        ]);
        if (ok) tally.sent++;
        else {
          tally.failed++;
          // Let the next run try again.
          if (claim?.id) await sb.from("email_tracking_hits").delete().eq("id", claim.id);
        }
      }
    }
  } catch (e) {
    console.error("[edition-trail] report failed", e);
  }
  return tally;
}
