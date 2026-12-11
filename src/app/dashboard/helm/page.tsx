// gy-command dashboard — The Helm: George's CRM pipeline (rebuilt 2026-07-17).
// Server component prepares plain rows (ref code, country flag, year, nights);
// HelmCrmTable renders the searchable, filterable at-a-glance table.

import Link from "next/link";
import { listHelmCrm } from "@/lib/helm-admin";
import { refCode } from "@/lib/helm/refcode";
import { helmDisplayName } from "@/lib/helm/addressing";
import { phoneCountry } from "@/lib/phone-country";
import { isFlexibleWindow, extendPlan } from "@/lib/helm/pipeline";
import { mergePipeline } from "@/lib/helm-admin";
import { signalsFromSalon, emailsByAddress, emailsForRequests, type HelmEmail } from "@/lib/helm/live";
import HelmCrmTable, { type CrmRow } from "./HelmCrmTable";

export const dynamic = "force-dynamic";

function nightsBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const a = new Date(from + "T00:00:00Z").getTime();
  const b = new Date(to + "T00:00:00Z").getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  const n = Math.round((b - a) / 86400000);
  return n >= 0 ? n : null;
}

export default async function HelmListPage() {
  const requests = await listHelmCrm();

  // Order of the list (2026-08-05, George: "πάνω πάνω να είναι οι
  // ενδιαφερόμενοι"). Lost still sinks to the bottom. Above it, the list is
  // sorted by how much the client has actually shown us, not by date:
  //
  //   1. In conversation. They answered. Nothing outranks a live thread.
  //   2. Read it repeatedly and went quiet. Five or more opens with no reply
  //      is the strongest unanswered signal there is: they want it and
  //      something is in the way. These are the calls worth making today.
  //   3. Opened at least once.
  //   4. Everyone else, newest first, as before.
  //
  // Within each band, the most recent open wins, then the newest request.
  const bandOf = (r: (typeof requests)[number]) => {
    if (r.status === "lost") return 9;
    if (r.status === "in_conversation" || r.status === "negotiating") return 0;
    const views = r.salon?.views ?? 0;
    if (views >= 5) return 1;
    if (views >= 1) return 2;
    return 3;
  };
  const sorted = [...requests].sort((a, b) => {
    const ba = bandOf(a), bb = bandOf(b);
    if (ba !== bb) return ba - bb;
    const la = a.salon?.last_at ?? "", lb = b.salon?.last_at ?? "";
    if (la !== lb) return String(lb).localeCompare(String(la));
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });

  // 2026-08-05 — the plan completes ITSELF. George: he works the column live
  // every morning and does not want a greyed "suggestion" plus a button on
  // seven rows; he wants each request to simply carry as many follow-ups as
  // it deserves. So on every visit, any live request whose saved plan is
  // shorter than the cadence recommends gets the missing tail APPENDED and
  // saved — his dates, his ticks, his order stay exactly as he left them,
  // because extendPlan only ever adds past the end. Once a plan is at full
  // strength this writes nothing, so the everyday page load stays read-only.
  await Promise.all(
    sorted.map(async (r) => {
      if (!["sent", "in_conversation", "negotiating"].includes(r.status)) return;
      const fu = r.pipeline?.fu;
      if (!Array.isArray(fu) || fu.length === 0) return;
      const extended = extendPlan(fu, r.dates_from ?? null);
      if (!extended) return;
      try {
        await mergePipeline(r.id, { fu: extended }, { syncFollowUpAt: true });
        r.pipeline = { ...r.pipeline, fu: extended };
      } catch {
        /* the page still renders the saved plan; next visit tries again */
      }
    }),
  );

  // 2026-11-06: every tracked email to each client (opened or not, links
  // pressed). Best-effort: the pipeline must render even if this read fails.
  let emailsById: Record<string, HelmEmail[]> = {};
  try {
    emailsById = emailsForRequests(
      sorted.map((r) => ({ id: r.id, client_email: r.client_email, created_at: r.created_at })),
      await emailsByAddress(),
    );
  } catch {
    emailsById = {};
  }

  const rows: CrmRow[] = sorted.map((r) => {
    const nights = nightsBetween(r.dates_from, r.dates_to);
    const pc = phoneCountry(r.client_whatsapp);
    const due = !!r.follow_up_at
      && ["sent", "in_conversation", "negotiating"].includes(r.status)
      && new Date(r.follow_up_at).getTime() <= Date.now();
    // Engagement from the Salon (the client actually opened / pressed interest).
    // The single strongest "call this one" signal a broker can have. Shared
    // with the minute poll (lib/helm/live.ts) so both read it the same way.
    const { salonViews, salonLastAt, interest, dwellYacht, dwellMin, dwellAll, holdYacht, holdAt } = signalsFromSalon(r.salon);
    // How long an un-worked request has been sitting (new/drafted only). Lets
    // George see at a glance which leads are going cold (George 2026-07-17).
    const waitingDays = ["new", "drafted"].includes(r.status) && r.created_at
      ? Math.max(0, Math.floor((Date.now() - new Date(r.created_at).getTime()) / 86400000))
      : null;
    // 2026-07-24 pipeline upgrade: sent moment, the 3-step follow-up plan,
    // George's notes and the flexible-window duration all come from
    // extraction.pipeline (already selected as a narrow JSON path).
    const p = r.pipeline || {};
    return {
      id: r.id,
      ref: refCode(r.created_at),
      // 2026-09-29: full name (title, first, surname), not the raw client_name.
      name: helmDisplayName(r),
      email: r.client_email || "",
      whatsapp: r.client_whatsapp || "",
      flag: pc?.flag || "",
      country: pc?.country || "",
      party: r.party_size || "",
      budget: r.budget || "",
      area: r.area || "",
      datesFrom: r.dates_from,
      datesTo: r.dates_to,
      year: r.dates_from ? new Date(r.dates_from).getUTCFullYear() : null,
      nights,
      isDay: nights !== null && nights <= 1,
      status: r.status,
      due,
      followUpAt: r.follow_up_at,
      isAgent: r.request_type === "travel_agent",
      createdAt: r.created_at,
      salonViews,
      salonLastAt,
      interest,
      dwellYacht,
      dwellMin,
      dwellAll,
      holdYacht,
      holdAt,
      emails: emailsById[r.id] || [],
      waitingDays,
      onNewsletter: r.on_newsletter,
      sentAt: p.sent_at ?? null,
      // Any length, not just three (2026-08-04): plans are now scaled to how far
      // away the charter is, so a long-lead request legitimately carries five or
      // six steps. The old `=== 3` test threw those away and the cell drew the
      // "Suggest dates" button instead of the plan George had just made.
      fu: Array.isArray(p.fu) && p.fu.length > 0
        ? p.fu.map((s) => ({ due: s.due, done_at: s.done_at ?? null, how: s.how ?? null, kind: s.kind, v: s.v, touch: s.touch, anchor: s.anchor }))
        : null,
      notes: p.notes ?? "",
      yachts: r.yacht_labels,
      wantedNights: p.wanted_nights ?? null,
      flexWindow: isFlexibleWindow(nights),
      // 2026-09-24: the booking on a won request (yacht taken, owner house,
      // payment, white label, papers). Present for every row so the column
      // can also show a booking George filled in before flipping to won.
      booking: {
        vessel: r.booking.vessel,
        ownerCompany: r.booking.owner_company,
        paymentStatus: r.booking.payment_status,
        whiteLabel: r.booking.white_label,
        cabinId: r.booking.cabin_id,
        docs: r.booking.documents.length,
        docTypes: Array.from(new Set(r.booking.documents.map((d) => d.type))),
        driveLink: r.booking.drive_folder_link,
      },
    };
  });

  const dueCount = rows.filter((r) => r.due).length;

  return (
    <div style={{ padding: 24, maxWidth: 1280, margin: "0 auto" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 10, letterSpacing: 3, textTransform: "uppercase", color: "#C9A84C", fontWeight: 500 }}>
            The Helm · Requests
          </div>
          <h1 style={{ margin: "6px 0 0 0", fontSize: 28, fontWeight: 300 }}>Charter pipeline</h1>
          {dueCount > 0 && (
            <div style={{ marginTop: 6, fontSize: 12, color: "#b45309", fontWeight: 600 }}>
              ● {dueCount} request{dueCount === 1 ? "" : "s"} need{dueCount === 1 ? "s" : ""} a follow-up today
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Link href="/dashboard/helm/inbox" style={{
            background: "#fff", color: "#0D1B2A", padding: "10px 18px", textDecoration: "none",
            fontSize: 10, letterSpacing: 2.5, textTransform: "uppercase", border: "1px solid rgba(13,27,42,0.25)",
          }}>
            GY Inbox
          </Link>
          <Link href="/dashboard/helm/yachts" style={{
            background: "#fff", color: "#0D1B2A", padding: "10px 18px", textDecoration: "none",
            fontSize: 10, letterSpacing: 2.5, textTransform: "uppercase", border: "1px solid rgba(13,27,42,0.25)",
          }}>
            The Fleet Book
          </Link>
          <Link href="/dashboard/helm/new" style={{
            background: "#0D1B2A", color: "#F8F5F0", padding: "10px 18px", textDecoration: "none",
            fontSize: 10, letterSpacing: 2.5, textTransform: "uppercase", border: "1px solid #C9A84C",
          }}>
            + New request
          </Link>
        </div>
      </header>

      <HelmCrmTable rows={rows} />
    </div>
  );
}
