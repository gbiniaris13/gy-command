// 2026-12-11 — the client's path through the Edition, on the Helm card.
// Session 1, 2, 3 with every page, the time on it, how far they scrolled,
// photos, brochure, time away; then the totals. Internal: never shown to a
// client. Server component, plain markup, like VisitPanel.
//
// Before the first trailed open there are only the old counters
// (extraction.salon.dwell): those are shown as they are, every yacht.

import { trailFor } from "@/lib/helm/edition-trail";
import { athensClock, fmtSecs, sessionHeading, stepText, totalsOf, type TrailRow, type TrailSession } from "@/lib/helm/edition-trail-build";

const box: React.CSSProperties = {
  marginTop: 12, padding: "10px 12px", background: "rgba(201,168,76,0.07)", border: "1px solid rgba(201,168,76,0.35)",
};
const kicker: React.CSSProperties = { fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: "#9CA3AF" };
const text: React.CSSProperties = { fontSize: 14, color: "#1f2937", lineHeight: 1.6 };
const small: React.CSSProperties = { fontSize: 11.5, color: "#6B7280", lineHeight: 1.6 };

function oldDwell(extraction: unknown): [string, number][] {
  const ex = extraction && typeof extraction === "object" ? (extraction as Record<string, unknown>) : null;
  const salon = ex?.salon && typeof ex.salon === "object" ? (ex.salon as { dwell?: Record<string, number> }) : null;
  return salon?.dwell ? Object.entries(salon.dwell).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]) : [];
}

export default async function EditionTrailPanel({ requestId, extraction }: { requestId: string; extraction: unknown }) {
  const trail = await trailFor(requestId);
  return <EditionTrailView trail={trail} extraction={extraction} />;
}

export function EditionTrailView({ trail, extraction }: {
  trail: { rows: TrailRow[]; sessions: TrailSession[] } | null;
  extraction: unknown;
}) {
  if (!trail || !trail.sessions.length) {
    const dwell = oldDwell(extraction);
    if (!dwell.length) return null;
    return (
      <div style={box}>
        <span style={kicker}>Time on each yacht in the Edition</span>
        <div style={{ ...text, marginTop: 4 }}>
          {dwell.map(([name, s], i) => (
            <span key={name}>{i > 0 ? " · " : ""}<b style={{ fontWeight: 600 }}>{name}</b> {fmtSecs(s)}</span>
          ))}
        </div>
        <div style={{ ...small, marginTop: 4 }}>All opens so far, added up. The step-by-step trail, session by session, starts with their next open.</div>
      </div>
    );
  }

  const { sessions, rows } = trail;
  // Never let the trail take the card down: if anything in the wording
  // fails, the panel is simply not shown.
  let totals: ReturnType<typeof totalsOf>;
  let heads: string[];
  let texts: string[][];
  try {
    totals = totalsOf(sessions, rows);
    heads = sessions.map((s) => sessionHeading(s));
    texts = sessions.map((s) => s.steps.map((st) => stepText(st)));
  } catch (e) {
    console.error("[edition-trail] panel failed", e);
    return null;
  }
  const last = sessions[sessions.length - 1];

  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <span style={kicker}>The Edition, step by step</span>
        <span style={{ fontSize: 11, color: "#1F6B45" }}>
          {totals.sessions} session{totals.sessions === 1 ? "" : "s"} · {fmtSecs(totals.activeSecs) || "under a minute"} in all · last {athensClock(last.end)}
        </span>
      </div>

      {sessions.map((s, si) => (
        <details key={s.sid} open={s === last || sessions.length <= 3} style={{ marginTop: 8 }}>
          <summary style={{ ...text, cursor: "pointer", fontWeight: 600 }}>{heads[si]}</summary>
          <div style={{ ...text, margin: "4px 0 0 14px" }}>
            {s.steps.map((st, i) => (
              <span key={i}>
                {i > 0 ? <span style={{ color: "#A8873B" }}> → </span> : null}
                <span title={athensClock(st.at)} style={st.type === "page" && st.yacht ? { fontWeight: 600 } : st.type === "page" ? undefined : { color: "#7A3E00" }}>
                  {texts[si][i]}
                </span>
              </span>
            ))}
          </div>
        </details>
      ))}

      <div style={{ marginTop: 10, borderTop: "1px solid rgba(201,168,76,0.35)", paddingTop: 8 }}>
        <span style={kicker}>Total</span>
        <div style={{ ...text, marginTop: 2 }}>
          {totals.pages.map((p, i) => {
            const extra = [
              p.visits > 1 ? `${p.visits} visits` : "",
              p.photos > 0 ? `${p.photos} photos` : "",
              totals.brochures.includes(p.label) ? "brochure opened" : "",
            ].filter(Boolean).join(", ");
            return (
              <span key={p.label}>
                {i > 0 ? " · " : ""}
                <span style={p.yacht ? { fontWeight: 600 } : undefined}>{p.label}</span> {fmtSecs(p.secs) || "0s"}
                {extra ? <span style={{ color: "#6B7280" }}> ({extra})</span> : null}
              </span>
            );
          })}
        </div>
        {totals.actions.length > 0 && (
          <div style={{ ...text, marginTop: 4 }}>They also {totals.actions.join("; ")}.</div>
        )}
        <div style={{ ...small, marginTop: 4 }}>
          Athens time. Time on a page means it was on their screen. Inside a partner&apos;s brochure we only know that it was opened and how long they were away.
        </div>
      </div>
    </div>
  );
}
