// @ts-nocheck
// src/lib/lighthouse-papers.ts
// 2026-12-29: the passport reader, the contract reader and the private box,
// lifted as they were from /api/lighthouse/{passport,contract,upload}, so that
// George's own app (api/hooks/app-lighthouse) reads papers with the same code
// and the same privacy rules. Who may call them is asked by the route.
import { NextResponse } from "next/server";
import OpenAI from "openai";

const ai = new OpenAI({
  apiKey: process.env.AI_API_KEY || "",
  baseURL: process.env.AI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai",
});
const MODEL = process.env.AI_MODEL || "gemini-2.5-flash";

// Passport reader for The Lighthouse. George uploads a passport photo
// from the dashboard; Gemini (vision, via the same OpenAI-compatible
// client as lib/ai) reads ONLY the three fields the Lighthouse needs
// and returns them for George to CONFIRM before anything is saved.
//
// Privacy rules, deliberate and non-negotiable (design session 29/8):
//   - The passport NUMBER is never extracted, never stored, never
//     returned. We wish people happy birthday; we do not need it.
//   - The image itself is not persisted by this route. If George
//     wants the file kept for charter paperwork he stores it in the
//     private box (see /api/lighthouse/upload) - separate, deliberate.
//   - Nothing writes to the database here; the CONFIRM step does.
export async function readPassport(form) {
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "no file" }, { status: 400 });
  }
  let buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) {
    return NextResponse.json({ error: "file too large (15MB max)" }, { status: 400 });
  }
  let mime = file.type || "image/jpeg";
  // Server-side belt to the client-side braces (the 3-minute passport,
  // 29/8): whatever arrives, normalise to a small JPEG before Gemini.
  // sharp ships with Next; a phone photo drops from 8MB to ~150KB and
  // the whole read lands in seconds. HEIC and exotic formats that
  // sharp cannot decode fall through with a clear error instead of a
  // silent crawl.
  if (!mime.includes("pdf")) {
    try {
      const sharp = (await import("sharp")).default;
      buf = await sharp(buf).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      mime = "image/jpeg";
    } catch {
      return NextResponse.json(
        { error: "δεν διαβάζεται αυτή η μορφή αρχείου, στείλε το ως JPEG ή PNG (ένα screenshot της σελίδας του διαβατηρίου αρκεί)" },
        { status: 422 },
      );
    }
  }

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "This is a passport photo page. Extract EXACTLY these fields and nothing else, as JSON: " +
              '{"full_name": "given names + surname as printed", "date_of_birth": "YYYY-MM-DD", "nationality": "country name in English"}. ' +
              "Do NOT include the passport number or any other field. If a field is unreadable use null. Reply with the JSON only.",
          },
          {
            type: "image_url",
            image_url: { url: `data:${mime};base64,${buf.toString("base64")}` },
          },
        ],
      },
    ],
    temperature: 0,
    // Gemini 2.5 spends "thinking" tokens from this same budget via the
    // OpenAI-compat layer; 200 died mid-thought and produced five words
    // of JSON (finish_reason: length) - George's "δεν διαβάστηκε".
    max_tokens: 3000,
  });

  const text = response.choices[0]?.message?.content || "";
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return NextResponse.json({ error: "could not read the document" }, { status: 422 });
  let fields;
  try {
    fields = JSON.parse(m[0]);
  } catch {
    return NextResponse.json({ error: "could not parse the document" }, { status: 422 });
  }
  // Belt and braces: even if the model disobeys, nothing beyond the
  // three fields leaves this route.
  return NextResponse.json({
    ok: true,
    fields: {
      full_name: fields.full_name ?? null,
      date_of_birth: fields.date_of_birth ?? null,
      nationality: fields.nationality ?? null,
    },
  });
}

// MYBA contract reader — George's own spec (29/8): "θα παίρνει μόνο
// τις ημερομηνίες, το όνομα του πελάτη και το σκάφος, και θα τον
// βρίσκει στην καρτέλα Πελάτες και θα τα κάνει update". Nothing else
// leaves the document: no fees, no clauses, no signatures.
export async function readContract(form) {
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "no file" }, { status: 400 });
  }
  let buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) {
    return NextResponse.json({ error: "file too large (15MB max)" }, { status: 400 });
  }
  let mime = file.type || "application/pdf";
  if (mime.includes("pdf")) {
    // George's spec (29/8, tested on his own signed Pi2 contract): a
    // MYBA runs 10+ pages and megabytes, but everything we want -
    // charterer, vessel, dates - sits in the top half of page ONE.
    // Send only that page: 5.4MB became 466KB and the read dropped
    // from a stall to ~4 seconds.
    try {
      const { PDFDocument } = await import("pdf-lib");
      const src = await PDFDocument.load(buf, { ignoreEncryption: true });
      if (src.getPageCount() > 1) {
        const out = await PDFDocument.create();
        const [p1] = await out.copyPages(src, [0]);
        out.addPage(p1);
        buf = Buffer.from(await out.save());
      }
    } catch {
      // Unparseable PDF: fall through with the original, Gemini may
      // still manage it.
    }
  } else {
    try {
      const sharp = (await import("sharp")).default;
      buf = await sharp(buf).rotate().resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      mime = "image/jpeg";
    } catch {
      return NextResponse.json(
        { error: "δεν διαβάζεται αυτή η μορφή, στείλε PDF ή φωτογραφία της πρώτης σελίδας" },
        { status: 422 },
      );
    }
  }

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "This is the first page of a yacht charter agreement (MYBA form). Extract EXACTLY these fields as JSON and NOTHING else: " +
              '{"charterer_name": "the charterer/client full name", "vessel": "the yacht name", "date_from": "YYYY-MM-DD charter start/delivery date", "date_to": "YYYY-MM-DD charter end/redelivery date"}. ' +
              "Do NOT extract fees, addresses, signatures or any other detail. If a field is unreadable use null. Reply with the JSON only.",
          },
          {
            type: "image_url",
            image_url: { url: `data:${mime};base64,${buf.toString("base64")}` },
          },
        ],
      },
    ],
    temperature: 0,
    max_tokens: 3000,
  });

  const text = response.choices[0]?.message?.content || "";
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return NextResponse.json({ error: "δεν βρέθηκαν τα στοιχεία στο έγγραφο" }, { status: 422 });
  let fields;
  try {
    fields = JSON.parse(m[0]);
  } catch {
    return NextResponse.json({ error: "δεν διαβάστηκε καθαρά, δοκίμασε φωτογραφία της πρώτης σελίδας" }, { status: 422 });
  }
  return NextResponse.json({
    ok: true,
    fields: {
      charterer_name: fields.charterer_name ?? null,
      vessel: fields.vessel ?? null,
      date_from: fields.date_from ?? null,
      date_to: fields.date_to ?? null,
    },
  });
}

// The private box. George uploads client documents (passports for
// charter paperwork) and they land in a PRIVATE Supabase storage
// bucket - no public URLs, service-role access only. The Lighthouse
// stores the derived dates; this box stores the paper.
export const BUCKET = "lighthouse-private";

export function sb() {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

async function ensureBucket() {
  const { url, key } = sb();
  const res = await fetch(`${url}/storage/v1/bucket/${BUCKET}`, {
    headers: { Authorization: `Bearer ${key}`, apikey: key },
  });
  if (res.ok) return;
  await fetch(`${url}/storage/v1/bucket`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ name: BUCKET, id: BUCKET, public: false }),
  });
}

export async function keepPaper(form) {
  const file = form.get("file");
  const person = String(form.get("person") || "unfiled").replace(/[^a-z0-9-]/gi, "_").slice(0, 60);
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "no file" }, { status: 400 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) {
    return NextResponse.json({ error: "file too large (15MB max)" }, { status: 400 });
  }
  await ensureBucket();
  const { url, key } = sb();
  const safeName = String(file.name || "document").replace(/[^a-z0-9.-]/gi, "_").slice(0, 80);
  const path = `${person}/${Date.now()}-${safeName}`;
  const up = await fetch(`${url}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      apikey: key,
      "Content-Type": file.type || "application/octet-stream",
      "x-upsert": "false",
    },
    body: buf,
  });
  if (!up.ok) {
    return NextResponse.json({ error: `storage ${up.status}: ${await up.text()}` }, { status: 500 });
  }
  return NextResponse.json({ ok: true, path, bucket: BUCKET, private: true });
}
