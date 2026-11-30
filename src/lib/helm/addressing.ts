// How The Helm addresses the request's counterparty when George writes to them:
// a DIRECT CLIENT gets the formal address ("Dear Mr. Smith,"); a TRAVEL AGENT is
// a partner we write to by first name ("Hey Dimitar,"). Shared by the follow-up,
// reply and booking routes so the voice is consistent everywhere.


export function agentFirstName(r: { client_name?: string | null; client_surname?: string | null }): string {
  const raw = (r.client_name || r.client_surname || "").toString().trim();
  const noTitle = raw.replace(/^(mr|mrs|ms|miss|dr|mx|sir|madam)\.?\s+/i, "").trim();
  return noTitle.split(/\s+/)[0] || "there";
}

// The name The Helm SHOWS for a request (George 29/9: "θέλω ονοματεπώνυμο,
// όχι Mr. Chavez"). Title, first name, surname, without repeating what the
// extraction already folded into client_name ("Mr. Bray", "the Clem Family",
// "Mr. Matthew" + surname Colford). Unknown first name shows title + surname.
export function helmDisplayName(r: {
  client_title?: string | null;
  client_name?: string | null;
  client_surname?: string | null;
  client_email?: string | null;
}): string {
  const title = (r.client_title || "").toString().trim().replace(/\.$/, "");
  const surname = (r.client_surname || "").toString().trim();
  let first = (r.client_name || "").toString().trim();
  first = first.replace(/^(mr|mrs|ms|miss|dr|mx)\.?\s+/i, "").trim();
  const fam = first.match(/^the\s+(.+?)\s+family$/i);
  if (fam) first = fam[1] === surname ? "" : fam[1];
  if (surname && first.toLowerCase() === surname.toLowerCase()) first = "";
  if (surname && first && first.toLowerCase().endsWith(" " + surname.toLowerCase())) {
    first = first.slice(0, -surname.length).trim();
  }
  const parts = [title ? `${title}.` : "", first, surname].filter(Boolean);
  if (!surname && !first) return (r.client_email || "").toString() || "(unnamed)";
  return parts.join(" ");
}

// 30/11/2026, George: "να μην ξεκινάει ποτέ με Dear Mrs. / Dear Mr. Εγώ τους
// μιλάω πιο φιλικά: Hey Annie, Hey Nancy, Hello Mike." Everywhere in the Helm:
// the client's first name, with the word George himself used last time
// (Hey / Hi / Hello; "Hey" when he has not written yet or wrote "Dear").
const TITLE = /^(mr|mrs|ms|miss|mx|dr|sir|madam)\.?$/i;
const cap = (w: string) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);
// A real first name: two letters at least ("V" is an initial), letters only.
const isName = (w: string) => !!w && !TITLE.test(w) && !w.includes("@") && /^[\p{L}][\p{L}'\-]+$/u.test(w);
// "PATRICIA" -> "Patricia", "brad" -> "Brad", "Jo-El" stays.
const nice = (w: string) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.split("-").map(cap).join("-") : w);

/** The client's first name from the record, or null. "Ms. Phua" is a title and
 *  a SURNAME (no first name); "Mr. Matthew" with surname Colford is a first name. */
export function firstNameFromRecord(r: { client_name?: string | null; client_surname?: string | null }): string | null {
  const raw = (r.client_name || "").toString().trim();
  const hadTitle = /^(mr|mrs|ms|miss|dr|mx|sir|madam)\.?\s+/i.test(raw);
  const n = raw.replace(/^(mr|mrs|ms|miss|dr|mx|sir|madam)\.?\s+/i, "").trim();
  if (/^the\s+.+\s+family$/i.test(n)) return null;
  const surname = (r.client_surname || "").toString().trim().toLowerCase();
  const words = n.split(/\s+/).filter(Boolean);
  const first = words[0] || "";
  if (!isName(first)) return null;
  if (surname && first.toLowerCase() === surname) return null;
  // A title followed by one word, with no other surname on file: that word is the surname.
  if (hadTitle && words.length === 1 && !surname) return null;
  return nice(first);
}

/** First name from an email display name ("Annie Castonguay" -> "Annie"). */
export function firstNameFromDisplay(display: string | null | undefined, surname?: string | null): string | null {
  const d = (display || "").replace(/<.*>/, "").replace(/["']/g, "").trim();
  if (!d || d.includes("@")) return null;
  const parts = d.replace(/,/g, " ").split(/\s+/).filter((x) => !TITLE.test(x));
  if (parts.length < 2) return null; // a single word may be a surname or a company
  const first = parts[0];
  if (!isName(first)) return null;
  if (surname && first.toLowerCase() === surname.trim().toLowerCase()) return null;
  return nice(first);
}

/** The name George himself used ("Hey Annie," -> "Annie"); never a title or surname. */
export function nameFromOpening(opening: string | null | undefined, surname?: string | null): string | null {
  const m = (opening || "").trim().match(/^(?:hey|hi|hello|dear)\s+([\p{L}][\p{L}'\-]*)\s*,/iu);
  if (!m || !isName(m[1])) return null;
  if (surname && m[1].toLowerCase() === surname.trim().toLowerCase()) return null;
  return nice(m[1]);
}

/** The greeting word George opened with ("Hey Annie," -> "Hey"); "Hey" by default. */
export function greetingWordFrom(opening: string | null | undefined): "Hey" | "Hi" | "Hello" {
  const m = (opening || "").trim().match(/^(hey|hi|hello)\b/i);
  return m ? (cap(m[1]) as "Hey" | "Hi" | "Hello") : "Hey";
}

export function helmSalutation(
  r: {
    request_type?: string | null;
    client_name?: string | null;
    client_title?: string | null;
    client_surname?: string | null;
    client_is_family?: boolean | null;
  },
  hints: { firstName?: string | null; georgeOpening?: string | null } = {},
): { salutation: string; isAgent: boolean } {
  const isAgent = r.request_type === "travel_agent";
  const word = greetingWordFrom(hints.georgeOpening);
  // The record, then the name George himself used, then their own emails.
  // Same for travel advisors ("Ms. Phua" is a surname: it used to read "Hey Phua,").
  const first = firstNameFromRecord(r) ?? nameFromOpening(hints.georgeOpening, r.client_surname) ?? (hints.firstName?.trim() || null);
  if (first) return { salutation: `${word} ${first},`, isAgent };
  // No first name anywhere: a warm greeting without a name, never "Dear Ms.".
  return { salutation: "Hello,", isAgent };
}
