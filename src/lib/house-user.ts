// Who may use the dashboard. A valid Google sign-in is not enough: the
// address must be one of the house's own. One list, read by the middleware,
// the sign-in callback and every route guard.
const HOUSE_EMAILS = new Set(["george@georgeyachts.com"]);

export function isHouseEmail(email: string | null | undefined): boolean {
  return HOUSE_EMAILS.has(String(email ?? "").trim().toLowerCase());
}
