"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { SECTIONS, SECTION_TITLE, type Item } from "@/lib/helm/morning/rules";

export default function MorningList() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async (live: boolean) => {
    setBusy(live ? "live" : "load"); setErr(null);
    try {
      const r = await fetch(`/api/helm/morning${live ? "?live=1" : ""}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "load-failed");
      setItems(j.items); setAt(j.at);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }, []);
  useEffect(() => { void load(false); }, [load]);

  async function done(i: Item) {
    setBusy(i.key); setErr(null);
    try {
      const r = await fetch("/api/helm/morning", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: i.key, sig: i.sig }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "save-failed");
      setItems((x) => (x ?? []).filter((y) => !(y.key === i.key && y.sig === i.sig)));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }

  const btn: React.CSSProperties = { minHeight: 40, padding: "8px 16px", border: "1px solid rgba(13,27,42,0.25)", background: "#fff", color: "#0D1B2A", fontSize: 13, cursor: "pointer", borderRadius: 2 };
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "24px 16px 60px", color: "#0D1B2A", background: "#fff", minHeight: "100vh" }}>
      <p style={{ margin: "0 0 6px", fontSize: 13 }}><Link href="/dashboard/helm" style={{ color: "#9A7B34" }}>The Helm</Link></p>
      <h1 style={{ fontFamily: "Georgia, serif", fontWeight: 400, fontSize: 26, margin: "0 0 12px", color: "#0D1B2A" }}>Morning Helm</h1>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", margin: "0 0 18px", fontSize: 13, color: "#6B7280" }}>
        <span>{at ? `Η λίστα της ${new Date(at).toLocaleString("el-GR", { timeZone: "Europe/Athens", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}` : "Δεν υπάρχει λίστα ακόμα."}</span>
        <button type="button" style={btn} disabled={busy !== null} onClick={() => load(true)}>{busy === "live" ? "Διαβάζω Gmail και WhatsApp, περίπου ένα λεπτό" : "Ανανέωση τώρα"}</button>
      </div>
      {err && <p style={{ color: "#A3261B", fontSize: 14 }}>Κάτι πήγε στραβά: {err}</p>}
      {!items && !err && <p style={{ fontSize: 14 }}>Φορτώνει</p>}
      {items && !items.length && at && <p style={{ fontSize: 16 }}>Όλα καθαρά για σήμερα.</p>}
      {SECTIONS.map((s) => {
        const of = (items ?? []).filter((i) => i.section === s);
        if (!of.length) return null;
        return (
          <section key={s} style={{ borderTop: "1px solid #E7E2D6", paddingTop: 14, marginTop: 22 }}>
            <h2 style={{ fontSize: 12, letterSpacing: 1.5, color: "#9A7B34", fontWeight: 600, margin: "0 0 10px" }}>{SECTION_TITLE[s]}</h2>
            {of.map((i) => (
              <div key={i.key + i.sig} style={{ display: "flex", gap: 14, justifyContent: "space-between", alignItems: "flex-start", padding: "9px 0" }}>
                <div style={{ fontSize: 14, lineHeight: 1.5, minWidth: 0, overflowWrap: "anywhere" }}>
                  {i.late && <span style={{ color: "#A3261B", fontSize: 11, letterSpacing: 1 }}>ΚΑΘΥΣΤΕΡΕΙ </span>}
                  <Link href={`/dashboard/helm/${i.requestId}`} style={{ color: "#0D1B2A", fontWeight: 600 }}>{i.client}</Link> <span style={{ color: "#6B7280" }}>{i.ref}</span> · {i.why}
                  <br />{i.action} <span style={{ color: "#6B7280" }}>{[i.clientTime, i.draft ? "draft έτοιμο στην καρτέλα" : ""].filter(Boolean).join(" · ")}</span>
                  {!!i.talking?.length && <><br /><span style={{ color: "#6B7280" }}>Πες: {i.talking.join(" · ")}</span></>}
                  {i.note && <><br /><span style={{ color: "#9A7B34" }}>{i.note}</span></>}
                </div>
                <button type="button" style={{ ...btn, flex: "0 0 auto" }} disabled={busy !== null} onClick={() => done(i)} aria-label={`Έγινε: ${i.client}`}>{busy === i.key ? "Σώζω" : "Έγινε"}</button>
              </div>
            ))}
          </section>
        );
      })}
    </main>
  );
}
