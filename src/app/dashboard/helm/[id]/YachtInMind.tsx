"use client";
// The client's own yacht, highlighted in the request summary so George sees it
// before he writes. Editable: he fills it in when they mention one by email or
// WhatsApp. Saves one key (extraction.yacht_in_mind) and nothing else.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { YACHT_IN_MIND_MAX } from "@/lib/helm/yacht-in-mind";

export default function YachtInMind({ requestId, initial }: { requestId: string; initial: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/helm/${requestId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ yacht_in_mind: draft }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "save-failed");
      const v = typeof j.yacht_in_mind === "string" ? j.yacht_in_mind : draft.trim();
      setValue(v); setDraft(v); setEditing(false);
      router.refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const label: React.CSSProperties = { fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: value ? "#7A5C12" : "#9CA3AF" };
  const btn: React.CSSProperties = { minHeight: 36, padding: "6px 14px", border: "1px solid rgba(13,27,42,0.25)", background: "#fff", color: "#0D1B2A", fontSize: 12.5, cursor: "pointer", borderRadius: 2 };

  if (editing) {
    return (
      <div style={{ marginTop: 12, padding: "10px 12px", background: "rgba(201,168,76,0.14)", border: "1px solid #C9A84C" }}>
        <label htmlFor="yacht-in-mind" style={{ ...label, color: "#7A5C12", display: "block", marginBottom: 6 }}>Yacht in mind</label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            id="yacht-in-mind" autoFocus value={draft} maxLength={YACHT_IN_MIND_MAX} disabled={busy}
            placeholder="A name or model, in the client's words"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } if (e.key === "Escape") { setDraft(value); setEditing(false); } }}
            style={{ flex: "1 1 260px", minHeight: 36, padding: "6px 10px", fontSize: 16, border: "1px solid rgba(13,27,42,0.25)", background: "#fff", color: "#0D1B2A", borderRadius: 2 }}
          />
          <button type="button" style={{ ...btn, background: "#0D1B2A", color: "#fff" }} disabled={busy} onClick={save}>{busy ? "Saving" : "Save"}</button>
          <button type="button" style={btn} disabled={busy} onClick={() => { setDraft(value); setEditing(false); setErr(null); }}>Cancel</button>
        </div>
        {err && <div role="alert" style={{ color: "#A3261B", fontSize: 12.5, marginTop: 6 }}>Not saved: {err}</div>}
      </div>
    );
  }
  if (!value) {
    return (
      <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 10 }}>
        <span style={label}>Yacht in mind</span>
        <button type="button" style={btn} onClick={() => setEditing(true)}>Add</button>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 12, padding: "10px 12px", background: "rgba(201,168,76,0.22)", border: "1px solid #C9A84C", borderLeft: "4px solid #C9A84C", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div style={label}>Yacht in mind</div>
        <div style={{ fontSize: 17, color: "#0D1B2A", fontWeight: 600, marginTop: 2 }}>{value}</div>
      </div>
      <button type="button" style={{ ...btn, flex: "0 0 auto" }} onClick={() => setEditing(true)}>Edit</button>
    </div>
  );
}
