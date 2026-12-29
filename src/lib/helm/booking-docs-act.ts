// src/lib/helm/booking-docs-act.ts
// 2026-12-29: moved out of the route unchanged, so that the page in the browser and
// George's own app (api/hooks/app-helm-booking) do the very same thing. No sign-in is
// checked here: whoever calls has checked it.
import { isHouseEmail } from "@/lib/house-user";
import { NextResponse } from "next/server";
import { getRequestLight } from "@/lib/helm-admin";
import {
  readBooking,
  mergeBooking,
  ensureBookingBucket,
  uploadBookingFile,
  downloadBookingFile,
  deleteBookingFile,
  safeFileName,
  bookingFolderName,
  DOC_TYPES,
  type BookingDoc,
  type DocType,
} from "@/lib/helm/booking";
import {
  driveScopeGranted,
  ensureFolderPath,
  uploadToDrive,
  DRIVE_ROOT_FOLDER,
  DRIVE_BOOKINGS_FOLDER,
} from "@/lib/google-drive";

const MAX_BYTES = 4 * 1024 * 1024;

async function sessionEmail(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const { createServerClient } = await import("@supabase/ssr");
    const jar = await cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { getAll: () => jar.getAll(), setAll: () => {} } },
    );
    const { data } = await supabase.auth.getUser();
    return isHouseEmail(data.user?.email) ? data.user!.email! : null;
  } catch {
    return null;
  }
}

/** One paper in. The request is multipart: file, type. */
export async function addBookingDoc(request: Request, id: string) {
  const r = await getRequestLight(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "expected multipart/form-data" }, { status: 400 });
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return NextResponse.json({ error: "no file" }, { status: 400 });
  const typeRaw = String(form.get("type") || "other");
  const type: DocType = (DOC_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as DocType) : "other";

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length === 0) return NextResponse.json({ error: "empty file" }, { status: 400 });
  if (bytes.length > MAX_BYTES) {
    return NextResponse.json({ error: `file too large (${(bytes.length / 1048576).toFixed(1)} MB, max 4 MB)` }, { status: 413 });
  }
  const mime = file.type || "application/octet-stream";
  const name = safeFileName(file.name || `${type}.bin`);
  const docId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const path = `${id}/${docId}-${name}`;

  try {
    await ensureBookingBucket();
    await uploadBookingFile(path, bytes, mime);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  const doc: BookingDoc = {
    id: docId,
    type,
    name,
    path,
    size: bytes.length,
    mime,
    uploaded_at: new Date().toISOString(),
    uploaded_by: await sessionEmail(),
    drive_file_id: null,
    drive_link: null,
    drive_error: null,
  };

  // Drive mirror, best effort: the private copy is already safe; a Drive
  // failure is recorded on the document and retried from "Sync to Drive".
  const current = readBooking(r.extraction);
  let folderId = current.drive_folder_id;
  let folderLink = current.drive_folder_link;
  try {
    if (await driveScopeGranted()) {
      if (!folderId) {
        const f = await ensureFolderPath([DRIVE_ROOT_FOLDER, DRIVE_BOOKINGS_FOLDER, bookingFolderName(r)]);
        folderId = f.id;
        folderLink = f.link;
      }
      const up = await uploadToDrive(folderId, name, mime, bytes);
      doc.drive_file_id = up.id;
      doc.drive_link = up.link;
    } else {
      doc.drive_error = "DRIVE_SCOPE_MISSING";
    }
  } catch (e) {
    doc.drive_error = (e as Error).message.slice(0, 200);
  }

  // Re-read right before writing so two uploads in a row never lose each other.
  const fresh = await getRequestLight(id);
  const latest = readBooking(fresh?.extraction);
  const booking = await mergeBooking(id, {
    documents: [...latest.documents, doc],
    drive_folder_id: folderId,
    drive_folder_link: folderLink,
  });
  return NextResponse.json({ ok: true, doc, booking });
}

/** The private file itself. */
export async function openBookingDoc(id: string, docId: string) {
  const r = await getRequestLight(id);
  if (!r) return new Response("not found", { status: 404 });
  const doc = readBooking(r.extraction).documents.find((d) => d.id === docId);
  if (!doc) return new Response("no such document", { status: 404 });
  try {
    const { bytes, mime } = await downloadBookingFile(doc.path);
    const inline = /^(application\/pdf|image\/)/.test(doc.mime || mime);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": doc.mime || mime,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${doc.name}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return new Response((e as Error).message, { status: 500 });
  }
}

export async function removeBookingDoc(id: string, docId: string) {
  const r = await getRequestLight(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  const booking = readBooking(r.extraction);
  const doc = booking.documents.find((d) => d.id === docId);
  if (!doc) return NextResponse.json({ error: "no such document" }, { status: 404 });
  try {
    await deleteBookingFile(doc.path);
  } catch {
    /* the record is removed regardless; a stray object in a private bucket harms nobody */
  }
  const next = await mergeBooking(id, { documents: booking.documents.filter((d) => d.id !== docId) });
  return NextResponse.json({ ok: true, booking: next });
}
