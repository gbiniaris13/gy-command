// The visits behind a request. Internal: never part of what a client or a
// supplier sees. Server component, plain markup.

import { minutes, yachtLabel, type Visit, type VisitStory } from "@/lib/helm/visit";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Athens" });

export default function VisitPanel({ story, visit }: { story: VisitStory & { tie: "certain" | "contact" }; visit: Visit | null }) {
  const small: React.CSSProperties = { fontSize: 11.5, color: "#6B7280", lineHeight: 1.6 };
  const back = story.visits.filter((v) => v.after).slice(-1)[0];
  const tags = visit ? Object.entries(visit.attribution).filter(([k]) => k.startsWith("utm_") || k === "ref").map(([, v]) => v).join(", ") : "";
  return (
    <div style={{ marginTop: 12, padding: "10px 12px", background: "rgba(201,168,76,0.07)", border: "1px solid rgba(201,168,76,0.35)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: "#9CA3AF" }}>Their visits to the site</span>
        <span style={{ fontSize: 11, color: story.tie === "certain" ? "#1F6B45" : "#7A3E00" }}>{story.tie === "certain" ? "Certain: the browser they wrote from" : "Tied to this client in an earlier form"}</span>
      </div>
      <div style={{ fontSize: 14, color: "#1f2937", marginTop: 4, lineHeight: 1.6 }}>
        <b style={{ fontWeight: 600 }}>{story.count === 1 ? "1 visit" : `${story.count} visits`}</b>
        {story.after > 0 ? ` (${story.before} before the request, ${story.after} after)` : ""} · first {when(story.first)} from {story.source}{tags ? ` (${tags})` : ""} · last {when(story.last)}
        {story.seconds >= 30 ? ` · ${minutes(story.seconds)} in all` : ""}
      </div>
      {story.yachts.length > 0 && (
        <div style={{ fontSize: 14, color: "#1f2937", marginTop: 4 }}>
          Yachts: {story.yachts.slice(0, 10).map((y, i) => (
            <span key={y.slug}>{i > 0 ? ", " : ""}<a href={`https://georgeyachts.com/yachts/${y.slug}`} target="_blank" rel="noopener noreferrer" style={{ color: "#0D1B2A" }}><b style={{ fontWeight: 600 }}>{yachtLabel(y.slug)}</b></a>{y.times > 1 ? ` (${y.times} visits)` : ""}</span>
          ))}
        </div>
      )}
      {back && (
        <div style={{ marginTop: 6, fontSize: 13, color: "#7A3E00" }}>
          Back on the site since they wrote: {when(back.start)}{back.yachts.length ? `, looking at ${back.yachts.map(yachtLabel).join(", ")}` : ""}
        </div>
      )}
      <details style={{ marginTop: 6 }}>
        <summary style={{ ...small, cursor: "pointer" }}>Visit by visit · times in Athens{story.timezone && story.timezone !== "Europe/Athens" ? ` · their device is on ${story.timezone.replace(/_/g, " ")} time` : ""}</summary>
        {[...story.visits].reverse().slice(0, 20).map((v) => (
          <div key={v.start} style={{ ...small, color: "#374151", marginTop: 6, paddingTop: 6, borderTop: "1px solid rgba(201,168,76,0.25)" }}>
            <b style={{ fontWeight: 600 }}>{when(v.start)}</b>{v.after ? " · after the request" : ""} · {v.source}{v.device ? ` · ${v.device}` : ""}{v.seconds >= 5 ? ` · ${minutes(v.seconds)}` : ""}{v.tabs > 1 ? ` · ${v.tabs} tabs` : ""}
            {v.acts.length ? <span style={{ display: "block" }}>{v.acts.join(" · ")}</span> : null}
            <span style={{ display: "block", overflowWrap: "anywhere" }}>{v.pages.slice(0, 14).map((p, i) => (
              <span key={p}>{i > 0 ? " → " : ""}<a href={`https://georgeyachts.com${p}`} target="_blank" rel="noopener noreferrer" style={{ color: "#0D1B2A" }}>{p === "/" ? "home" : p.replace(/^\//, "")}</a></span>
            ))}</span>
          </div>
        ))}
      </details>
    </div>
  );
}
