// src/lib/helm/edition-trail-build.ts
// 2026-12-11 — the client's path through an Edition, session by session.
//
// George: "όταν στέλνω σε ένα πελάτη μου το link to the edition, θέλω την
// πλήρη αναφορά ότι πάτησε εκεί, έκατσε εκεί τόση ώρα, διάβασε αυτό, άνοιξε
// την μπροσούρα αυτού, μετά πήγε εκεί, μετά ξαναγύρισε εκεί. Σε κάθε session
// που τα ανοίγει, session 1, session 2, session 3 και total."
//
// Pure: no database, no server imports. The rows come from
// lib/helm/edition-trail.ts (email_tracking_hits, token "ed:<request id>");
// this file turns them into sessions, totals and the plain-text report that
// both the Helm card and the email show.

export type TrailRow = {
  at: string;
  /** event: view pg pl away back photo zoom brochure video yacht hold wa cabin pdf */
  k: string;
  /** session id, made in the reader's browser */
  sid: string;
  /** browser id, kept across sessions on one device */
  dev: string;
  /** "iPhone", "Mac"... from the user agent */
  device: string;
  /** "New York, NY, US" from the edge headers */
  place: string;
  /** page kind (cover, letter, yacht...) */
  p?: string;
  /** page label as the reader saw it (yacht name, itinerary title...) */
  l?: string;
  /** yacht name for actions */
  y?: string;
  /** seconds (time on a page, or time away) */
  s?: number;
  /** how far down the page they scrolled, percent */
  d?: number;
  /** photo index (0-based) */
  n?: number;
  /** the reader's own clock (ms), for order inside a session */
  c?: number;
};

export type TrailStep =
  | {
      type: "page";
      at: string;
      label: string;
      yacht: boolean;
      again: boolean;
      secs: number | null;
      /** true when the page was still open at the last thing we heard (phone locked, tab closed) */
      atLeast?: boolean;
      depth: number | null;
      photos: number;
      zooms: number;
      notes: string[];
    }
  | { type: "away"; at: string; secs: number | null }
  | { type: "reopen"; at: string };

export type TrailSession = {
  sid: string;
  n: number;
  start: string;
  end: string;
  device: string;
  place: string;
  otherDevice: boolean;
  activeSecs: number;
  steps: TrailStep[];
};

export type TrailTotals = {
  sessions: number;
  activeSecs: number;
  pages: { label: string; yacht: boolean; secs: number; visits: number; photos: number }[];
  brochures: string[];
  actions: string[];
};

const PAGE_DIFF_CAP = 600; // a page left open without a signal counts at most 10 minutes
const ACTION_NOTE: Record<string, (y: string) => string> = {
  brochure: (y) => `opened ${y ? `${y}'s` : "her"} digital brochure`,
  yacht: (y) => `pressed "This one interests us"${y ? ` on ${y}` : ""}`,
  hold: (y) => `asked to hold ${y || "her"} dates for 48 hours`,
  wa: (y) => (y ? `opened WhatsApp to ask about ${y}` : "opened WhatsApp to write to you"),
  cabin: () => "opened The Cabin",
  video: () => "played the video",
  pdf: () => "downloaded the PDF",
};

function secsBetween(a: string, b: string): number {
  return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
}

/** Photos looked at: the first is on screen from the start, the rest were turned to. */
function photosSeen(turnedTo: Set<number>): number {
  if (!turnedTo.size) return 0;
  return turnedTo.has(0) ? turnedTo.size : turnedTo.size + 1;
}

function mostCommon(xs: string[]): string {
  const m = new Map<string, number>();
  for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
  let best = "", n = 0;
  for (const [k, v] of m) if (v > n) { best = k; n = v; }
  return best;
}

export function buildSessions(rowsIn: TrailRow[]): TrailSession[] {
  const rows = rowsIn
    .filter((r) => r.sid && r.at && Number.isFinite(Date.parse(r.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // Inside one session, the reader's own clock decides the order (two
  // beacons can reach us the other way round). Rows without it keep theirs.
  const bySid = new Map<string, TrailRow[]>();
  for (const r of rows) {
    const list = bySid.get(r.sid);
    if (list) list.push(r);
    else bySid.set(r.sid, [r]);
  }

  const sessions: TrailSession[] = [];
  const devOf = new Map<string, string>();
  for (const [sid, list] of bySid) {
    if (list.every((r) => typeof r.c === "number")) list.sort((a, b) => (a.c as number) - (b.c as number));
    const steps: TrailStep[] = [];
    const seen = new Set<string>();
    let cur: Extract<TrailStep, { type: "page" }> | null = null;
    let curPhotos = new Set<number>();
    let lastAway: Extract<TrailStep, { type: "away" }> | null = null;
    let end = list.reduce((m, r) => (Date.parse(r.at) > Date.parse(m) ? r.at : m), list[0].at);

    const closeCur = () => {
      if (cur) cur.photos = photosSeen(curPhotos);
      cur = null;
      curPhotos = new Set<number>();
    };

    for (const r of list) {
      switch (r.k) {
        case "view":
          if (steps.length) { closeCur(); steps.push({ type: "reopen", at: r.at }); }
          break;
        case "pg": {
          closeCur();
          const label = (r.l || r.p || "page").trim();
          const step: Extract<TrailStep, { type: "page" }> = {
            type: "page", at: r.at, label, yacht: r.p === "yacht",
            again: seen.has(label), secs: null, depth: null, photos: 0, zooms: 0, notes: [],
          };
          seen.add(label);
          steps.push(step);
          cur = step;
          lastAway = null;
          break;
        }
        case "pl": {
          const label = (r.l || r.p || "page").trim();
          const target = cur && cur.label === label ? cur : null;
          if (target) {
            if (typeof r.s === "number") target.secs = (target.secs ?? 0) + Math.max(0, Math.round(r.s));
            if (typeof r.d === "number") target.depth = Math.max(target.depth ?? 0, Math.min(100, Math.round(r.d)));
          }
          closeCur();
          break;
        }
        case "away": {
          closeCur();
          const a: Extract<TrailStep, { type: "away" }> = { type: "away", at: r.at, secs: null };
          steps.push(a);
          lastAway = a;
          break;
        }
        case "back":
          if (lastAway && lastAway.secs === null) lastAway.secs = typeof r.s === "number" ? Math.max(0, Math.round(r.s)) : secsBetween(lastAway.at, r.at);
          lastAway = null;
          break;
        case "photo":
          if (cur && typeof r.n === "number") curPhotos.add(r.n);
          break;
        case "zoom":
          if (cur) cur.zooms++;
          break;
        default: {
          const note = ACTION_NOTE[r.k];
          if (!note) break;
          // On her own page the yacht's name goes without saying.
          const here = cur as Extract<TrailStep, { type: "page" }> | null;
          const text = note(here && r.y === here.label ? "" : r.y || "");
          if (here) here.notes.push(text);
          else {
            // An action with no page open (rare): hang it on the last page step.
            const lastPage = [...steps].reverse().find((s) => s.type === "page") as Extract<TrailStep, { type: "page" }> | undefined;
            if (lastPage) lastPage.notes.push(text);
          }
        }
      }
    }
    closeCur();

    // Pages with no leave signal (the phone was locked, the tab killed):
    // the time until the next thing they did, capped. The last page of a
    // session: at least until the last thing we heard from it.
    const lastAt = list.reduce((m, r) => (Date.parse(r.at) > Date.parse(m) ? r.at : m), list[0].at);
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.type !== "page" || s.secs !== null) continue;
      const next = steps[i + 1];
      if (next) s.secs = Math.min(PAGE_DIFF_CAP, secsBetween(s.at, next.at));
      else { s.secs = Math.min(PAGE_DIFF_CAP, secsBetween(s.at, lastAt)); s.atLeast = true; }
    }

    // The end of the session: the last row, or the last page's end if later.
    for (const s of steps) {
      if (s.type === "page" && s.secs !== null) {
        const e = new Date(Date.parse(s.at) + s.secs * 1000).toISOString();
        if (Date.parse(e) > Date.parse(end)) end = e;
      }
    }

    const activeSecs = steps.reduce((a, s) => a + (s.type === "page" ? s.secs ?? 0 : 0), 0);
    devOf.set(sid, list[0].dev);
    sessions.push({
      sid,
      n: 0,
      start: list.reduce((m, r) => (Date.parse(r.at) < Date.parse(m) ? r.at : m), list[0].at),
      end,
      device: mostCommon(list.map((r) => r.device)),
      place: list.find((r) => r.place)?.place ?? "",
      otherDevice: false,
      activeSecs,
      steps,
    });
  }

  sessions.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const firstDev = sessions.length ? devOf.get(sessions[0].sid) ?? "" : "";
  sessions.forEach((s, i) => {
    s.n = i + 1;
    const dev = devOf.get(s.sid) ?? "";
    s.otherDevice = i > 0 && !!dev && !!firstDev && dev !== firstDev;
  });
  return sessions;
}

export function totalsOf(sessions: TrailSession[], rows: TrailRow[] = []): TrailTotals {
  const pages = new Map<string, { label: string; yacht: boolean; secs: number; visits: number; photos: Set<number> }>();
  const brochures = new Set<string>();
  const actions: string[] = [];
  for (const s of sessions) {
    for (const st of s.steps) {
      if (st.type !== "page") continue;
      const p = pages.get(st.label) ?? { label: st.label, yacht: st.yacht, secs: 0, visits: 0, photos: new Set<number>() };
      p.secs += st.secs ?? 0;
      p.visits += 1;
      pages.set(st.label, p);
      for (const note of st.notes) {
        if (/digital brochure/.test(note)) { brochures.add(st.label); continue; }
        // On her own page the note leaves her name out; the totals put it back.
        const full = st.yacht && !note.includes(st.label) ? `${note} on ${st.label}` : note;
        if (!actions.includes(full)) actions.push(full);
      }
    }
  }
  // Distinct photos per yacht across every session, from the raw rows.
  const sorted = [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const curBySid = new Map<string, string | null>();
  for (const r of sorted) {
    if (r.k === "pg") curBySid.set(r.sid, (r.l || r.p || "").trim());
    else if (r.k === "pl" || r.k === "away") curBySid.set(r.sid, null);
    else if (r.k === "photo" && typeof r.n === "number") {
      const cur = curBySid.get(r.sid) ?? null;
      const p = cur ? pages.get(cur) : undefined;
      if (p) p.photos.add(r.n);
    }
  }
  return {
    sessions: sessions.length,
    activeSecs: sessions.reduce((a, s) => a + s.activeSecs, 0),
    pages: [...pages.values()]
      .map((p) => ({ label: p.label, yacht: p.yacht, secs: p.secs, visits: p.visits, photos: photosSeen(p.photos) }))
      .sort((a, b) => b.secs - a.secs),
    brochures: [...brochures],
    actions,
  };
}

// ── wording ────────────────────────────────────────────────────────────────

export function fmtSecs(s: number | null | undefined): string {
  if (s === null || s === undefined) return "";
  const n = Math.max(0, Math.round(s));
  if (n < 60) return `${n}s`;
  const m = Math.floor(n / 60), r = n % 60;
  if (m >= 10 || r === 0) return `${Math.round(n / 60)} min`;
  return `${m} min ${r}s`;
}

export function athensClock(iso: string, withDate = true): string {
  const d = new Date(iso);
  return d.toLocaleString("en-GB", {
    timeZone: "Europe/Athens",
    ...(withDate ? { day: "numeric", month: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function sessionHeading(s: TrailSession): string {
  const where = [s.device, s.place].filter(Boolean).join(", ");
  return [
    `Session ${s.n}`,
    athensClock(s.start),
    where + (s.otherDevice ? " (a different device from session 1)" : ""),
    fmtSecs(s.activeSecs) || "under a minute",
  ].filter(Boolean).join(" · ");
}

/** One step in words: "MY STAR 1 min 6s (scrolled 80%, 5 photos, zoomed 1)". */
export function stepText(st: TrailStep): string {
  if (st.type === "away") {
    return st.secs === null ? "left the Edition and did not come back" : `left the Edition for ${fmtSecs(st.secs)}, then came back`;
  }
  if (st.type === "reopen") return "opened the link again";
  const bits: string[] = [];
  if (st.depth !== null && st.depth >= 90) bits.push("read to the end");
  else if (st.depth !== null && st.depth > 0) bits.push(`scrolled ${st.depth}%`);
  if (st.photos > 0) bits.push(`${st.photos} photos`);
  if (st.zooms > 0) bits.push(`zoomed ${st.zooms}`);
  bits.push(...st.notes);
  const t = st.atLeast ? `${fmtSecs(st.secs)} or more` : fmtSecs(st.secs);
  return `${st.label}${st.again ? " (again)" : ""}${t ? ` ${t}` : ""}${bits.length ? ` (${bits.join(", ")})` : ""}`;
}

/** The plain-text report the email carries. */
export function reportText(opts: {
  client: string;
  sessions: TrailSession[];
  rows: TrailRow[];
  focus?: string;
  helmUrl?: string;
}): { subject: string; body: string } {
  const { client, sessions, rows } = opts;
  const focus = sessions.find((s) => s.sid === opts.focus) ?? sessions[sessions.length - 1];
  const totals = totalsOf(sessions, rows);
  const lines: string[] = [];
  if (focus) {
    lines.push(sessionHeading(focus), "");
    for (const st of focus.steps) lines.push(`  ${athensClock(st.at, false)}  → ${stepText(st)}`);
    lines.push("");
  }
  if (sessions.length > 1) {
    lines.push("All sessions");
    for (const s of sessions) lines.push(`  ${sessionHeading(s)}`);
    lines.push("");
  }
  lines.push(`Total · ${totals.sessions} session${totals.sessions === 1 ? "" : "s"} · ${fmtSecs(totals.activeSecs) || "under a minute"}`);
  for (const p of totals.pages) {
    const extra = [
      p.visits > 1 ? `${p.visits} visits` : "",
      p.photos > 0 ? `${p.photos} photos seen` : "",
      totals.brochures.includes(p.label) ? "brochure opened" : "",
    ].filter(Boolean).join(", ");
    lines.push(`  ${p.label}  ${fmtSecs(p.secs) || "0s"}${extra ? `  (${extra})` : ""}`);
  }
  if (totals.actions.length) {
    lines.push("", "They also", ...totals.actions.map((a) => `  ${a}`));
  }
  lines.push(
    "",
    "Times are Athens time. Time on a page means the page was on their screen.",
    "What happens inside a partner's brochure is not visible: only that it was opened and how long they were away.",
  );
  if (opts.helmUrl) lines.push("", opts.helmUrl);
  const subject = focus
    ? `Edition: ${client}, session ${focus.n} · ${fmtSecs(focus.activeSecs) || "under a minute"}`
    : `Edition: ${client}`;
  return { subject, body: lines.join("\n") };
}
