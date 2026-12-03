"use client";
// The client's local time, live, next to the phone it comes from. Internal.

import { useEffect, useState } from "react";
import { clientClock, HOW_LABEL, type ClientZones } from "@/lib/helm/client-clock";

export default function ClientClock({ zones, at }: { zones: ClientZones; at: number }) {
  const [now, setNow] = useState(at);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const c = clientClock(zones, now);
  if (!c) return null;
  return (
    <div style={{ fontSize: 13, color: "#374151", marginTop: 6, lineHeight: 1.6 }}>
      Their time <b style={{ fontWeight: 600, color: "#0D1B2A" }}>{c.now}</b> · {c.place}
      {c.window ? <> · call or WhatsApp <b style={{ fontWeight: 600, color: "#0D1B2A" }}>{c.window.day === "tomorrow" ? "tomorrow " : ""}{c.window.athens}</b> Athens ({c.window.client} theirs)</> : null}
      <span style={{ display: "block", fontSize: 11.5, color: "#6B7280" }}>{HOW_LABEL[c.how]}</span>
    </div>
  );
}
