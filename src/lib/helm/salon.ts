// The Private Salon (2026-07-16, George's GO) — the proposal as a LIVE page
// on /p/<token>, alongside the PDF. This module assembles the sanitized view
// model the page renders:
//   • text/pricing come from proposal_json (exactly what George approved),
//   • photos come from combined_media / storage URLs — NEVER the base64 data
//     URIs embedded in proposal_json (megabytes of HTML would make the page
//     slow on a phone, and a slow link undoes the whole impression),
//   • the personal video link lives in review_draft.salon_video (no schema
//     change), set from the combined panel.
// Salon is DIRECT-CLIENT ONLY: travel-agent / white-label proposals keep the
// straight PDF redirect (a George-branded page would break white-label).

import { createServiceClient } from "@/lib/supabase-server";
import { getRequestWithProposal } from "@/lib/helm-admin";
import { optimizedUrl } from "@/lib/helm/cloudinary";
import { dossiersForNames, dossierKey } from "@/lib/helm/dossier";
import { confirmationDayFor, datesDiffer, onlyHomePort, voyageDates } from "@/lib/helm/edition-facts";
import { fleetPhotosForNames } from "@/lib/helm/fleet-photo";
import type { CombinedProposal, CombinedYacht } from "@/lib/helm/proposal-template";

export type SalonYachtMedia = { main?: string; gallery: string[]; brochure?: string };

export type SalonModel = {
  requestId: string;
  proposal: CombinedProposal;
  /** keyed by normalized yacht name */
  media: Record<string, SalonYachtMedia>;
  videoUrl: string | null;
  // When George first sent this request's edition (extraction.pipeline.sent_at).
  // Masthead only: it says nothing about when a yacht was confirmed.
  sentAt: string | null;
  /** What each yacht's page may say, keyed by normalized name: the day HER
   *  offer reached us (null = say nothing), whether her dates differ from the
   *  client's, and the Fleet Book's highlights when the edition has none. */
  facts: Record<string, { confirmedOn: string | null; highlights: string[] | null }>;
  /** The dates the client asked for. */
  requestDates: { from: string | null; to: string | null };
  createdAt: string | null;
  // "No. 41": this edition's place in the run of editions George has
  // composed, counted from the requests that carry a proposal.
  issueNo: number | null;
  // No. 2, No. 3: a later edition for the same client (extraction.edition_no).
  editionNo: number | null;
  // After the yes (George, 2 October 2026): the same link becomes "The
  // <Surname> Week", built from the booking and The Cabin.
  week: SalonWeek | null;
  clientWhatsApp: string | null;
  hasPdf: boolean;
};

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

function isHttpUrl(u: unknown): u is string {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

/** Build the Salon view model, or null when this request must NOT get a
 *  Salon (agent/white-label, single mode, or nothing generated yet). */
export type SalonWeek = {
  vessel: string;
  from: string | null;
  to: string | null;
  portEmbarkation: string | null;
  portDisembarkation: string | null;
  berth: string | null;
  crew: { role: string; years: number | null }[];
  menu: { title: string | null; tagline: string | null; sections: { name: string; items: string[] }[] } | null;
  /** The Cabin's state for the "Your Cabin" page (2026-10-03). */
  cabin: {
    id: string;
    percent: number;
    submitted: boolean;
    pending: string[];          // friendly names of sections still open
    guestsOnManifest: number;
    partySize: number | null;
  } | null;
};

const SECTION_NAME: Record<string, string> = {
  arrival: "Arrival and transfers",
  guests: "Who is coming",
  health: "Health and allergies",
  itinerary: "Where you would like to go",
  life_aboard: "Life aboard",
  dining: "The table",
  beverages: "The cellar",
  little_things: "The little things",
  children: "The children",
};

function parseJson(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return null; }
}

function titleRole(s: string): string {
  const t = String(s || "").replace(/_/g, " ").trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

async function weekFor(r: { status?: string | null; extraction?: unknown; party_size?: string | null }): Promise<SalonWeek | null> {
  if (r.status !== "won") return null;
  const booking = (r.extraction as { booking?: { vessel?: unknown; cabin_id?: unknown; white_label?: unknown } } | null)?.booking;
  const vessel = typeof booking?.vessel === "string" ? booking.vessel.trim() : "";
  if (!vessel || booking?.white_label === true) return null;
  const week: SalonWeek = {
    vessel, from: null, to: null, portEmbarkation: null, portDisembarkation: null, berth: null, crew: [], menu: null, cabin: null,
  };
  const cabinId = typeof booking?.cabin_id === "string" ? booking.cabin_id : null;
  if (!cabinId) return week;
  try {
    const db = createServiceClient();
    const { data: c } = await db
      .from("cabins")
      .select("charter_period_from, charter_period_to, port_embarkation, port_disembarkation, berth_label, crew_display, sample_menu, brief_completion_percent, brief_submitted_at, status")
      .eq("id", cabinId)
      .maybeSingle();
    if (!c) return week;
    // The Cabin's state: how far the brief is, what is still open, how many
    // guests are on the manifest. Read-only here; the Cabin itself is the
    // place to write, reached through the edition's own door (/cabin).
    try {
      const { data: secs } = await db.from("cabin_brief_sections").select("section_key, completed").eq("cabin_id", cabinId);
      const doneKeys = new Set((secs ?? []).filter((x) => x.completed).map((x) => String(x.section_key)));
      const { count } = await db.from("cabin_guests_manifest").select("id", { count: "exact", head: true }).eq("cabin_id", cabinId);
      const partySize = Number(String(r.party_size ?? "").match(/\d+/)?.[0] ?? "");
      const pending = Object.keys(SECTION_NAME).filter((k) => k !== "children" && !doneKeys.has(k)).map((k) => SECTION_NAME[k]);
      week.cabin = {
        id: cabinId,
        percent: Math.max(0, Math.min(100, Number(c.brief_completion_percent ?? 0) || 0)),
        submitted: !!c.brief_submitted_at,
        pending: c.brief_submitted_at ? [] : pending,
        guestsOnManifest: count ?? 0,
        partySize: Number.isFinite(partySize) && partySize > 0 ? partySize : null,
      };
    } catch { /* the week stands without the Cabin's state */ }
    week.from = c.charter_period_from ?? null;
    week.to = c.charter_period_to ?? null;
    week.portEmbarkation = c.port_embarkation ?? null;
    week.portDisembarkation = c.port_disembarkation ?? null;
    week.berth = c.berth_label ?? null;
    // Crew by role only (George: names and faces change; the role is what
    // is promised). Years of experience when the Cabin has a number.
    const crew = parseJson(c.crew_display);
    if (Array.isArray(crew)) {
      week.crew = crew
        .map((m) => {
          const role = titleRole(String((m as { role?: unknown })?.role ?? ""));
          const y = Number((m as { years_experience?: unknown })?.years_experience);
          return role ? { role, years: Number.isFinite(y) && y > 0 ? y : null } : null;
        })
        .filter((x): x is { role: string; years: number | null } => x !== null);
    }
    const menu = parseJson(c.sample_menu) as { title?: unknown; tagline?: unknown; sections?: unknown } | null;
    if (menu && Array.isArray(menu.sections)) {
      week.menu = {
        title: typeof menu.title === "string" ? menu.title : null,
        tagline: typeof menu.tagline === "string" ? menu.tagline : null,
        sections: (menu.sections as { name?: unknown; items?: unknown; dishes?: unknown }[])
          .map((s) => ({
            name: String(s?.name ?? "").trim(),
            items: ((Array.isArray(s?.items) ? s.items : Array.isArray(s?.dishes) ? s.dishes : []) as unknown[])
              .map((x) => (typeof x === "string" ? x : String((x as { name?: unknown })?.name ?? ""))).filter(Boolean).slice(0, 5),
          }))
          .filter((s) => s.name && s.items.length > 0)
          .slice(0, 8),
      };
    }
  } catch {
    /* the booking stands without the Cabin's details */
  }
  return week;
}

async function issueNumberFor(createdAt: string | null): Promise<number | null> {
  if (!createdAt) return null;
  try {
    const db = createServiceClient();
    const { count } = await db
      .from("helm_requests")
      .select("id", { count: "exact", head: true })
      .not("proposal_json", "is", null)
      .lte("created_at", createdAt);
    return typeof count === "number" && count > 0 ? count : null;
  } catch {
    return null;
  }
}

export async function salonData(requestId: string): Promise<SalonModel | null> {
  const r = await getRequestWithProposal(requestId);
  if (!r || !r.proposal_json) return null;
  if (r.request_type === "travel_agent") return null;
  const proposal = r.proposal_json as CombinedProposal;
  if (proposal.mode !== "combined" || proposal.white_label) return null;
  if (!Array.isArray(proposal.yachts) || !proposal.yachts.length) return null;

  // name -> media URLs. combined_media is keyed by the ORIGINAL card index;
  // the card's (possibly edited) name lives in review_draft, falling back to
  // the extraction. Excluded yachts simply never match a proposal yacht.
  const media: Record<string, SalonYachtMedia> = {};
  const cm = (r.combined_media && typeof r.combined_media === "object"
    ? r.combined_media
    : {}) as Record<string, { main_url?: string; brochure_url?: string; extra_urls?: unknown }>;
  const draftYachts = Array.isArray((r.review_draft as { yachts?: unknown[] } | null)?.yachts)
    ? ((r.review_draft as { yachts: { vessel?: { name?: string } }[] }).yachts)
    : [];
  const exYachts = Array.isArray((r.extraction as { yachts?: unknown[] } | null)?.yachts)
    ? ((r.extraction as { yachts: { vessel_name?: { value?: string } }[] }).yachts)
    : [];
  const count = Math.max(draftYachts.length, exYachts.length, Object.keys(cm).length);
  for (let i = 0; i < count; i++) {
    const name = norm(draftYachts[i]?.vessel?.name || exYachts[i]?.vessel_name?.value);
    if (!name) continue;
    const m = cm[String(i)] || {};
    const gallery = (Array.isArray(m.extra_urls) ? m.extra_urls : [])
      .filter(isHttpUrl)
      .slice(0, 24)
      .map((u) => optimizedUrl(u));
    const entry: SalonYachtMedia = { gallery };
    if (isHttpUrl(m.main_url)) entry.main = optimizedUrl(m.main_url);
    if (isHttpUrl(m.brochure_url)) entry.brochure = m.brochure_url;
    media[name] = entry;
  }

  // The Fleet Book (George, 19 October 2026: "PI2 and EFFIE STAR from the
  // Fleet Book have NO photos"). The PDF already fell back to the yacht's
  // folder; the Salon read only the card's manual media, so a Fleet Book
  // yacht arrived on the web edition without a single photograph. Same order
  // as the PDF: George's card, then the folder, then our own site photos.
  try {
    const silent = proposal.yachts.filter((y) => {
      const m = media[norm(y.name)];
      return !m || (!m.main && !m.gallery.length);
    });
    if (silent.length) {
      const names = silent.map((y) => String(y.name || ""));
      const [dossiers, fleet] = await Promise.all([dossiersForNames(names), fleetPhotosForNames(names)]);
      for (const y of silent) {
        const name = norm(y.name);
        const entry: SalonYachtMedia = media[name] || { gallery: [] };
        const d = dossiers[dossierKey(y.name)];
        const own = fleet[String(y.name || "")] || [];
        const main = d?.main_url && isHttpUrl(d.main_url) ? d.main_url : own[0];
        const extras = d?.extra_urls?.length ? d.extra_urls : own.slice(1);
        if (main) entry.main = optimizedUrl(main);
        if (!entry.gallery.length) entry.gallery = extras.filter(isHttpUrl).slice(0, 24).map((u) => optimizedUrl(u));
        if (!entry.brochure && d?.brochure_url && isHttpUrl(d.brochure_url)) entry.brochure = d.brochure_url;
        media[name] = entry;
      }
    }
  } catch {
    /* the edition stands without the folder's photographs */
  }

  const facts: SalonModel["facts"] = {};
  const cardNames = draftYachts.map((y) => y?.vessel?.name);
  for (const y of proposal.yachts) {
    facts[norm(y.name)] = {
      confirmedOn: confirmationDayFor(
        String(y.name || ""),
        r.extraction as Parameters<typeof confirmationDayFor>[1],
        cardNames,
        typeof r.supplier_raw === "string" ? r.supplier_raw : "",
      ),
      highlights: null,
    };
  }
  try {
    const thin = proposal.yachts.filter((y) => onlyHomePort(y.salon_extras?.highlights));
    if (thin.length) {
      const folders = await dossiersForNames(thin.map((y) => String(y.name || "")));
      for (const y of thin) {
        const h = folders[dossierKey(y.name)]?.highlights;
        if (h?.length && !onlyHomePort(h)) facts[norm(y.name)].highlights = h;
      }
    }
  } catch {
    /* the edition keeps its own line */
  }

  // George's kill switch (2026-07-16): "no video this time" without losing
  // the saved link - the panel checkbox sets salon_video_off and the client
  // simply sees no video block.
  const draft = r.review_draft as { salon_video?: unknown; salon_video_off?: unknown } | null;
  const videoUrlRaw = draft?.salon_video;
  const videoUrl = draft?.salon_video_off === true ? null : isHttpUrl(videoUrlRaw) ? videoUrlRaw : null;

  return {
    requestId,
    proposal,
    media,
    videoUrl,
    sentAt: (() => {
      const p = (r.extraction as { pipeline?: { sent_at?: unknown } } | null)?.pipeline;
      return typeof p?.sent_at === "string" ? p.sent_at : null;
    })(),
    facts,
    requestDates: { from: r.dates_from ?? null, to: r.dates_to ?? null },
    createdAt: typeof r.created_at === "string" ? r.created_at : null,
    issueNo: await issueNumberFor(typeof r.created_at === "string" ? r.created_at : null),
    editionNo: (() => { const n = Number((r.extraction as { edition_no?: unknown } | null)?.edition_no); return Number.isFinite(n) && n > 1 ? n : null; })(),
    week: await weekFor(r),
    clientWhatsApp: r.client_whatsapp ? String(r.client_whatsapp) : null,
    hasPdf: !!r.proposal_pdf_path,
  };
}

/** Media for one proposal yacht (matched by name), with graceful emptiness. */
export function mediaFor(model: SalonModel, y: CombinedYacht): SalonYachtMedia {
  return model.media[norm(y.name)] || { gallery: [] };
}

/** What this yacht's page may say (matched by name). */
export function factsFor(model: SalonModel, y: CombinedYacht): SalonModel["facts"][string] & { datesDiffer: boolean } {
  return {
    ...(model.facts[norm(y.name)] || { confirmedOn: null, highlights: null }),
    datesDiffer: datesDiffer(voyageDates(y.voyage_line), model.requestDates),
  };
}
