"use client";

// The Helm — new request intake. Manual only: George pastes the
// client brief and the raw central-agency email. On submit we create
// the request (status 'new') and link/create the contact by email.
// Generating the proposal + email comes from the detail page later.

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function NewHelmRequestPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [f, setF] = useState({
    request_type: "direct_client" as "direct_client" | "travel_agent",
    client_name: "",
    client_title: "Mr",
    client_surname: "",
    client_is_family: false,
    client_email: "",
    client_whatsapp: "",
    occasion: "",
    party_size: "",
    dates_from: "",
    dates_to: "",
    area: "",
    budget: "",
    special_requests: "",
    brief: "",
    supplier_raw: "",
    mode: "single" as "single" | "combined",
    no_myba: false,
    show_ghost_credit: true,
  });

  function set<K extends keyof typeof f>(k: K, v: (typeof f)[K]) {
    setF((prev) => ({ ...prev, [k]: v }));
  }

  // Address book — recent contacts from past requests, for autocomplete.
  type BookContact = {
    email: string; name: string | null; surname: string | null;
    title: string | null; whatsapp: string | null; request_type: string | null;
  };
  const [book, setBook] = useState<BookContact[]>([]);
  useEffect(() => {
    fetch("/api/helm/contacts-suggest")
      .then((r) => r.json())
      .then((j) => setBook(Array.isArray(j.contacts) ? j.contacts : []))
      .catch(() => {});
  }, []);

  // When the typed email matches a known contact, prefill their details
  // (picking from the address book = "use this person").
  function onEmailChange(v: string) {
    set("client_email", v);
    const hit = book.find((c) => c.email?.trim().toLowerCase() === v.trim().toLowerCase());
    if (hit) {
      if (hit.request_type === "direct_client" || hit.request_type === "travel_agent") set("request_type", hit.request_type);
      if (hit.surname) set("client_surname", hit.surname);
      if (hit.name) set("client_name", hit.name);
      if (hit.title) set("client_title", hit.title);
      if (hit.whatsapp) set("client_whatsapp", hit.whatsapp);
    }
  }

  const agent = f.request_type === "travel_agent";

  async function submit() {
    if (!f.client_name && !f.client_email && !f.supplier_raw.trim()) {
      setError("Add at least a client name, an email, or the supplier text.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = {
        ...f,
        dates_from: f.dates_from || null,
        dates_to: f.dates_to || null,
      };
      const r = await fetch("/api/helm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "create-failed");
      router.push(`/dashboard/helm/${j.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 880, margin: "0 auto" }}>
      <Link href="/dashboard/helm" style={{ color: "#0D1B2A", fontSize: 12, letterSpacing: 1.5, textTransform: "uppercase" }}>
        ← All requests
      </Link>
      <header style={{ marginTop: 14, marginBottom: 18 }}>
        <div style={{ fontSize: 10, letterSpacing: 3, textTransform: "uppercase", color: "#C9A84C", fontWeight: 500 }}>
          The Helm · New request
        </div>
        <h1 style={{ margin: "6px 0 0 0", fontSize: 26, fontWeight: 300 }}>Add a charter request</h1>
      </header>

      {/* request type */}
      <section style={card}>
        <div style={cardLabel}>Request type</div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {([
            ["direct_client", "Direct Client", "The client receives the full George Yachts proposal."],
            ["travel_agent", "Travel Agent", "White-label PDF (no George Yachts identity). The contact below is the agent."],
          ] as const).map(([key, label, hint]) => (
            <label key={key} style={{
              flex: "1 1 260px", display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer",
              border: `1px solid ${f.request_type === key ? "#0D1B2A" : "rgba(13,27,42,0.15)"}`,
              background: f.request_type === key ? "rgba(13,27,42,0.03)" : "#fff", padding: "10px 12px",
            }}>
              <input type="radio" name="request_type" checked={f.request_type === key}
                onChange={() => { set("request_type", key); if (key === "travel_agent") set("client_is_family", false); }}
                style={{ marginTop: 3 }} />
              <span>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
                <span style={{ display: "block", fontSize: 11.5, color: "#6b7280", marginTop: 2 }}>{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      {/* client / agent */}
      <section style={card}>
        <div style={cardLabel}>{agent ? "Travel agent — the agent's details (the proposal PDF is white-labeled)" : "Client — formal addressing (never a bare first name)"}</div>
        <div style={{ display: "grid", gridTemplateColumns: "110px 1fr 1fr", gap: 12 }}>
          <label style={{ display: "block" }}>
            <div style={fieldLabel}>Title</div>
            <select
              value={f.client_title}
              onChange={(e) => set("client_title", e.target.value)}
              style={{ width: "100%", padding: 9, border: "1px solid rgba(13,27,42,0.15)", fontSize: 13, fontFamily: "inherit", marginTop: 4, background: "#fff" }}
            >
              {["Mr", "Mrs", "Ms", "Dr", "Mx"].map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <Input label={agent ? "Agent surname (required to send)" : "Surname (required to send)"} value={f.client_surname} onChange={(v) => set("client_surname", v)} placeholder="Reynolds" />
          <Input label={agent ? "Agent first name (optional)" : "First name (optional · internal)"} value={f.client_name} onChange={(v) => set("client_name", v)} placeholder="James" />
        </div>
        {!agent && (
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer", margin: "12px 0" }}>
            <input type="checkbox" checked={f.client_is_family} onChange={(e) => set("client_is_family", e.target.checked)} />
            Family booking (address as the {f.client_surname || "[Surname]"} Family)
          </label>
        )}
        {!agent && !f.client_email.trim() && (
          <p style={{ margin: "0 0 8px", fontSize: 12, color: "#8A6A1F" }}>
            Χωρίς email δεν θα πάρει τις κάρτες των γιορτών (Lighthouse). Το αίτημα αποθηκεύεται κανονικά.
          </p>
        )}
        <div style={grid2}>
          <Input label={agent ? "Agent email" : "Email"} type="email" value={f.client_email} onChange={onEmailChange} placeholder="name@example.com" list="helm-contacts" />
          <datalist id="helm-contacts">
            {book.map((c) => (
              <option key={c.email} value={c.email}>
                {[c.title, c.surname, c.name].filter(Boolean).join(" ")}{c.request_type === "travel_agent" ? " · agent" : ""}
              </option>
            ))}
          </datalist>
          <Input label={agent ? "Agent WhatsApp / phone" : "WhatsApp / phone"} value={f.client_whatsapp} onChange={(v) => set("client_whatsapp", v)} placeholder="+1 …" />
          <Input label="Occasion" value={f.occasion} onChange={(v) => set("occasion", v)} placeholder="wedding · birthday · family · corporate" />
          <Input label="Party size" value={f.party_size} onChange={(v) => set("party_size", v)} placeholder="e.g. 6 guests + 2 children" />
          <Input label="Area / embarkation-disembarkation" value={f.area} onChange={(v) => set("area", v)} placeholder="e.g. Mykonos to Mykonos" />
          <Input label="Budget" value={f.budget} onChange={(v) => set("budget", v)} placeholder="e.g. EUR 50,000" />
          <Input label="Dates from" type="date" value={f.dates_from} onChange={(v) => set("dates_from", v)} />
          <Input label="Dates to" type="date" value={f.dates_to} onChange={(v) => set("dates_to", v)} />
        </div>
      </section>

      {/* brief */}
      <section style={card}>
        <div style={cardLabel}>The brief — what the client wants + your notes (internal, never sent to the supplier)</div>
        <textarea
          value={f.brief}
          onChange={(e) => set("brief", e.target.value)}
          rows={4}
          placeholder="Bachelor group, wants a power cat with a good deck and sound system, non-sailors, flexible on the exact week…"
          style={textarea}
        />
      </section>

      {/* special requests — supplier-safe */}
      <section style={card}>
        <div style={cardLabel}>Special requests — included in the central-agency inquiry (no names)</div>
        <textarea
          value={f.special_requests}
          onChange={(e) => set("special_requests", e.target.value)}
          rows={3}
          placeholder="toys, dietary, accessibility, preferred style of yacht…"
          style={textarea}
        />
      </section>

      {/* supplier */}
      <section style={card}>
        <div style={cardLabel}>Supplier email(s) — paste raw; stays internal, never shown to the client</div>
        <textarea
          value={f.supplier_raw}
          onChange={(e) => set("supplier_raw", e.target.value)}
          rows={8}
          placeholder="Paste the central-agency email(s) here, including rates, APA %, VAT %, brochure/video links…"
          style={textarea}
        />
      </section>

      {/* proposal options */}
      <section style={card}>
        <div style={cardLabel}>Proposal options</div>
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center" }}>
          <div>
            <div style={fieldLabel}>Format</div>
            <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
              {(["single", "combined"] as const).map((m) => (
                <label key={m} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                  <input type="radio" name="mode" checked={f.mode === m} onChange={() => set("mode", m)} />
                  {m === "single" ? "Single yacht (6-page)" : "Combined (tiered selection)"}
                </label>
              ))}
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
            <input type="checkbox" checked={f.no_myba} onChange={(e) => set("no_myba", e.target.checked)} />
            No MYBA block (daily / bareboat)
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
            <input type="checkbox" checked={f.show_ghost_credit} onChange={(e) => set("show_ghost_credit", e.target.checked)} />
            Show Ghost colophon
          </label>
        </div>
      </section>

      {error && <p style={{ color: "#b91c1c", fontSize: 13, marginTop: 12 }}>{error}</p>}

      <div style={{ marginTop: 18, display: "flex", gap: 12 }}>
        <button type="button" onClick={submit} disabled={busy} style={{
          background: "#0D1B2A", color: "#F8F5F0", border: "1px solid #C9A84C",
          padding: "12px 24px", fontSize: 11, letterSpacing: 2.5, textTransform: "uppercase",
          cursor: busy ? "default" : "pointer",
        }}>
          {busy ? "Creating…" : "Create request"}
        </button>
        <Link href="/dashboard/helm" style={{
          padding: "12px 24px", fontSize: 11, letterSpacing: 2.5, textTransform: "uppercase",
          color: "#6b7280", textDecoration: "none", border: "1px solid rgba(13,27,42,0.12)",
        }}>
          Cancel
        </Link>
      </div>
    </div>
  );
}

function Input({
  label, value, onChange, placeholder, type = "text", list,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; list?: string;
}) {
  return (
    <label style={{ display: "block" }}>
      <div style={fieldLabel}>{label}</div>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        list={list}
        style={{ width: "100%", padding: 9, border: "1px solid rgba(13,27,42,0.15)", fontSize: 13, fontFamily: "inherit", marginTop: 4 }}
      />
    </label>
  );
}

const card: React.CSSProperties = {
  background: "#fff", border: "1px solid rgba(13,27,42,0.08)",
  padding: "14px 16px", marginTop: 14,
};
const cardLabel: React.CSSProperties = {
  fontSize: 10, letterSpacing: 2.5, textTransform: "uppercase",
  color: "#6b7280", marginBottom: 12,
};
const fieldLabel: React.CSSProperties = {
  fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: "#9CA3AF",
};
const grid2: React.CSSProperties = {
  display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12,
};
const textarea: React.CSSProperties = {
  width: "100%", padding: 10, border: "1px solid rgba(13,27,42,0.15)",
  fontSize: 13, fontFamily: "inherit", resize: "vertical",
};
