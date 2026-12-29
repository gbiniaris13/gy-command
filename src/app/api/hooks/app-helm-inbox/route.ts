// /api/hooks/app-helm-inbox
//
// The GY Inbox from George's own app, the Command Center (2026-12-29). The
// same code as the page in the browser: a paper is read and filed at once
// when it is clear whose it is, otherwise it waits for a word from him.
//
//   POST JSON { move, … }:
//     read     what waits, and the charters a paper can go under
//     file     { key, charter, type } a waiting paper goes under a charter
//     forget   { key } a waiting paper is dropped; its email stays in Gmail
//   POST the raw bytes of one paper, with the headers
//     x-move: add, x-doc-name (percent encoded)
//
// Nothing here sends anything to anybody.

import { NextRequest, type NextResponse } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { DOC_TYPES, readBooking, safeFileName } from "@/lib/helm/booking";
import { actInbox } from "@/lib/helm/inbox-act";
import { inboxOverview, readPending, type Pending } from "@/lib/helm/inbox-documents";
import { loadCharters, type Charter } from "@/lib/helm/timeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // the paper is read, as on the Helm's page

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 4000;
const MAX_FILE = Math.floor(3.8 * 1024 * 1024);
const TWICE_MS = 10 * 60_000;
const KINDS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/webp": "webp",
};
// The names the page gives to the kinds of paper.
const LABEL: Record<string, string> = {
  contract: "Contract (MYBA)",
  passport: "Passport",
  payment_proof: "Payment proof",
  invoice: "Invoice",
  crew_list: "Crew / guest list",
  preference_sheet: "Preference sheet",
  other: "Other",
};

type Asked = Record<string, unknown>;
type Said = Record<string, unknown>;
type CharterLite = { id: string; client: string; vessel: string; from: string; to: string };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bad = () => answer({ error: "bad_request" }, 400);
const again = () => answer({ error: "try_again" }, 502);
const no = (why: string, more: Said = {}) => answer({ ok: false, why, ...more });
const label = (t: string) => LABEL[t] ?? t;

const asPage = (body: Said) =>
  new Request("http://helm.door/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Said }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Said };
}

// ── What the app reads ─────────────────────────────────────────────────────

/** The charter the page preselects: the one that carries the name of the guess. */
function guessId(p: Pending, charters: CharterLite[]): string | null {
  if (!p.guess) return null;
  const g = p.guess.split(" · ")[0];
  return charters.find((c) => c.client === g)?.id ?? null;
}

function waitingOf(p: Pending, charters: CharterLite[]) {
  return {
    key: p.key,
    name: p.name,
    from: line(p.from, 200),
    at: moment(p.received_at),
    size: Number(p.size) || null,
    summary: line(p.reading?.summary, 200),
    type: p.reading?.type ?? "other",
    guess: line(p.guess, 200),
    guessCharter: guessId(p, charters),
  };
}

/** The page as it now stands. */
async function whole(more: Said = {}) {
  const { pending, charters } = await inboxOverview();
  return answer({
    ok: true,
    waiting: pending.map((p) => waitingOf(p, charters)),
    charters: charters.map((c) => ({ id: c.id, client: c.client, vessel: c.vessel, from: day(c.from), to: day(c.to) })),
    types: Object.entries(LABEL).map(([value, l]) => ({ value, label: l })),
    ...more,
  });
}

// ── What he does ───────────────────────────────────────────────────────────

/** A paper of this name, put under this charter by the inbox a moment ago. */
function justFiled(c: Charter, name: string, by: string[], size?: number) {
  return readBooking(c.row.extraction).documents.find((d) =>
    d.name === safeFileName(name) && by.includes(d.uploaded_by ?? "") && (size === undefined || d.size === size) &&
    Date.parse(d.uploaded_at) > Date.now() - TWICE_MS);
}

async function file(asked: Asked) {
  const key = text(asked.key);
  const id = text(asked.charter);
  const type = text(asked.type);
  if (!key || key.length > 200 || !UUID.test(id) || !(DOC_TYPES as readonly string[]).includes(type)) return bad();
  const [pending, charters] = await Promise.all([readPending(), loadCharters()]);
  const c = charters.find((x) => x.id === id);
  if (!c) return no("no_charter");
  const p = pending.find((x) => x.key === key);
  const say = (name: string) => `${name}: filed as ${label(type)} under ${c.client}.`;
  if (!p) {
    const name = text(asked.name);
    return name && justFiled(c, name, ["gy-inbox"]) ? whole({ say: say(name) }) : no("gone", { say: "That paper is no longer waiting." });
  }
  const { status, said } = await ran(actInbox(asPage({ action: "file", key, request_id: id, type })));
  if (status === 404) return no("gone", { say: text(said.error) });
  // The one 500 the page words itself: the paper could not be read again.
  if (status === 500 && text(said.error).startsWith("I could not read")) return no("unreadable", { say: text(said.error) });
  return status === 200 ? whole({ say: say(p.name) }) : again();
}

async function forget(asked: Asked) {
  const key = text(asked.key);
  if (!key || key.length > 200) return bad();
  const { status } = await ran(actInbox(asPage({ action: "discard", key })));
  return status === 200 ? whole() : again();
}

async function add(req: NextRequest) {
  const mime = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!Object.hasOwn(KINDS, mime)) return no("kind");
  let name = "";
  try {
    name = decodeURIComponent(req.headers.get("x-doc-name") ?? "").trim().slice(-200);
  } catch {
    return bad();
  }
  name ||= `paper.${KINDS[mime]}`;
  const big = () => no("too_big", { say: "Over 3.8 MB: email it to yourself with GY INBOX in the subject and it files itself." });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE) return big();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return bad();
  if (bytes.length > MAX_FILE) return big();

  const filedSay = (type: string, client: string, vessel: string) => `${name}: filed as ${label(type)} under ${client}, ${vessel}.`;
  const unsureSay = (client: string | null) => `${name}: I was not sure whose it is${client ? ` (my guess: ${client})` : ""}. Decide below.`;

  // The same paper a moment ago: the answer was lost on the way, and he sent it again.
  const [pending, charters] = await Promise.all([readPending(), loadCharters()]);
  const parked = pending.find((p) =>
    p.key.startsWith("drop:") && p.name === name && p.size === bytes.length && Date.parse(p.received_at ?? "") > Date.now() - TWICE_MS);
  if (parked) return whole({ filed: null, key: parked.key, say: unsureSay(parked.guess?.split(" · ")[0] ?? null) });
  for (const c of charters) {
    const d = justFiled(c, name, ["gy-inbox-drop"], bytes.length);
    if (d) return whole({ filed: { charter: c.id, type: d.type, name: d.name }, key: null, say: filedSay(d.type, c.client, c.vessel) });
  }

  const form = new FormData();
  form.append("file", new File([bytes], name, { type: mime }));
  const { status, said } = await ran(actInbox(new Request("http://helm.door/", { method: "POST", body: form })));
  if (status !== 200) return again();
  const filed = said.filed as { id: string; client: string; vessel: string; type: string; name: string } | undefined;
  if (filed) return whole({ filed: { charter: filed.id, type: filed.type, name: filed.name }, key: null, say: filedSay(filed.type, filed.client, filed.vessel) });
  const guess = said.suggestion as { client?: string } | null;
  return whole({ filed: null, key: (said.pending as Pending).key, say: unsureSay(guess?.client ?? null) });
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  try {
    if (req.headers.get("x-move") === "add") return await add(req);

    let asked: Asked;
    try {
      const raw = await req.text();
      const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
      if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
      asked = body as Asked;
    } catch {
      return bad();
    }
    switch (asked.move) {
      case "read":
        return await whole();
      case "file":
        return await file(asked);
      case "forget":
        return await forget(asked);
      default:
        return bad();
    }
  } catch {
    return again();
  }
}
