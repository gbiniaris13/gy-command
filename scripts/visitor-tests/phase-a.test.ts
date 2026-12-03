// npx tsx --test scripts/visitor-tests/*.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { clientZones, clientClock, contactWindow, intlDigits } from "../../src/lib/helm/client-clock";
import { askedNotOnCard, askedYachts } from "../../src/lib/helm/yacht-asked";
import { flagsFor } from "../../src/lib/helm/fleet-flags";
import { measurementMarks, MEASUREMENT_CHANGES } from "../../src/lib/logbookClean";
import { athensMidnight, athensWeekStart, cleanStats, isPrivateRelay, kindOf } from "../../src/lib/visitor-clean";

const AZUL = Date.parse("2026-12-03T13:48:33Z");
const at = (phone: string, now = AZUL, tz: string | null = null) => clientClock(clientZones(tz, phone), now);

test("the Azul lead: Mexico City, 07:48", () => {
  const c = at("+52 55 3000 0000");
  assert.equal(c?.now, "07:48"); assert.equal(c?.place, "Mexico City"); assert.equal(c?.how, "area");
  assert.deepEqual(c?.window, { day: "today", athens: "17:00-22:00", client: "09:00-14:00" });
  assert.equal(at("+5215530000000")?.now, "07:48"); // old mobile "1"
});
test("Mexico outside the known areas is a range, never one city", () => {
  const c = at("+52 844 300 0000");
  assert.equal(c?.how, "range"); assert.equal(c?.now, "05:48 to 08:48");
});
test("US area codes", () => {
  assert.equal(at("+1 323 555 0000")?.now, "05:48");
  assert.equal(at("(651) 319-0000")?.now, "07:48");
  assert.equal(at("1-586-555-0000")?.now, "08:48");
  assert.equal(at("17135550000")?.now, "07:48");
  assert.equal(at("+1 208 555 0000")?.how, "range");
  assert.equal(at("+1 416 555 0000")?.now, "08:48");
});
test("an unknown +1 code is a range, not New York", () => assert.equal(at("+1 999 555 0000")?.how, "range"));
test("countries", () => {
  assert.equal(at("+44 7700 900000")?.now, "13:48"); assert.equal(at("+972 50 000 0000")?.now, "15:48");
  assert.equal(at("+33 6 00 00 00 00")?.how, "country"); assert.equal(at("+61 400 000 000")?.how, "range");
  assert.equal(at("+37060000000")?.place, "Lithuania"); assert.equal(at("+353 87 000 0000")?.now, "13:48");
});
test("no number, no guess", () => {
  for (const p of ["", "call me", "697 038 0999", "12345", null as unknown as string]) assert.equal(clientZones(null, p), null, String(p));
  assert.equal(intlDigits("0697038099"), null);
});
test("the zone set by hand wins", () => assert.equal(at("+44 7700 900000", AZUL, "America/New_York")?.now, "08:48"));
test("late night in Athens: tomorrow", () => {
  const w = contactWindow(["Europe/Athens"], Date.parse("2026-12-03T20:30:00Z"));
  assert.equal(w?.day, "tomorrow"); assert.equal(w?.athens, "09:00-20:00");
});
test("the window is inside 09:00-20:00 in both edges of a range", () => {
  const w = contactWindow(["America/Los_Angeles", "America/New_York"], AZUL);
  assert.equal(w?.athens, "19:00-22:00");
});

test("asked yachts come only from the client's own words", () => {
  assert.deepEqual(askedYachts(null, "Website inquiry.\nYacht of interest: S/CAT Azul\nPhone/WhatsApp: x"), ["S/CAT Azul"]);
  assert.deepEqual(askedYachts({ yacht_in_mind: "Azul", visitor: { yachts: ["ALMA"] } }, ""), ["Azul"]);
  assert.deepEqual(askedYachts({ yacht_in_mind: "Not sure yet" }, ""), []);
});
test("not on the card", () => {
  const ex = (names: string[], mind = "") => ({ yacht_in_mind: mind, yachts: names.map((name) => ({ name })) });
  const brief = "Yacht of interest: S/CAT Azul";
  assert.deepEqual(askedNotOnCard(ex(["S/CAT AZUL", "ALMA"]), brief).missing, []);
  assert.deepEqual(askedNotOnCard(ex(["ALMA"]), brief), { missing: ["S/CAT Azul"], onCard: 1 });
  assert.deepEqual(askedNotOnCard(ex([]), brief).missing, []); // no yachts yet, no flag
  assert.deepEqual(askedNotOnCard(null, brief).missing, []);
  assert.deepEqual(askedNotOnCard({ yacht_in_mind: "Lagoon 55", yachts: [{ name: "X", builder: "Lagoon", model: "55" }] }, "").missing, []);
  assert.deepEqual(askedNotOnCard(ex(["ALMA"], "ALMA or something like it"), "").missing, []);
  assert.deepEqual(askedNotOnCard(ex(["PALMA"], "ALMA"), "").missing, ["ALMA"]); // whole words
});
test("Azul flag only for Azul", () => {
  assert.equal(flagsFor(["S/CAT Azul", "AZUL"]).length, 1);
  assert.equal(flagsFor(["AZULITA", null, undefined, "ALMA"]).length, 0);
});

test("Logbook mark: nothing today, one per change when a day is written", () => {
  assert.deepEqual(MEASUREMENT_CHANGES.map((c) => c.day), ["2026-12-03"]);
  assert.deepEqual(measurementMarks(["2026-12-02"]), []);
  const ch = [{ day: "2027-01-12", what: ["people" as const], label: "banner" }];
  assert.deepEqual(measurementMarks(["2027-01-11"], ch), []);
  assert.deepEqual(measurementMarks(["2027-01-11", "2027-01-12"], ch), [{ date: "2027-01-12", kind: "measurement", label: "αλλαγή μέτρησης: banner" }]);
});

const row = (p: Record<string, unknown>) => ({ session_id: Math.random().toString(), visitor_id: "v1", started_at: "2026-12-03T12:00:00Z", country: "MX", os: "iOS", browser: "Safari", ip_company: "Telcel", pages_visited: ["/"], time_on_site: 0, active_seconds: 0, ...p });
test("relay is a person, with no city", () => {
  const r = row({ ip_company: "Akamai Technologies, Inc.", ip_is_hosting: true });
  assert.equal(isPrivateRelay(r), true); assert.equal(kindOf(r, new Set()), "person");
  assert.equal(isPrivateRelay(row({ ip_company: "Cloudflare, Inc.", browser: "Chrome" })), false);
  assert.equal(isPrivateRelay(row({})), false);
});
test("counts are people, not tabs and not machines", () => {
  const rows = [row({}), row({}), row({ visitor_id: "v2", ip_company: "Facebook, Inc." }), row({ visitor_id: "v3", started_at: "2026-12-01T12:00:00Z" }), row({ visitor_id: "v4", started_at: "2026-11-28T12:00:00Z" }), row({ visitor_id: "me", referrer_url: "https://command.georgeyachts.com/x" })];
  const { stats } = cleanStats(rows, athensMidnight(AZUL), athensWeekStart(AZUL));
  assert.deepEqual(stats, { today: 1, week: 2, hot: 0, captured: 0, machinesToday: 1, machinesWeek: 1 });
});
test("Athens days, winter and summer", () => {
  assert.equal(athensMidnight(AZUL), "2026-12-02T22:00:00.000Z");
  assert.equal(athensMidnight(Date.parse("2026-07-10T21:30:00Z")), "2026-07-10T21:00:00.000Z");
  assert.equal(athensWeekStart(AZUL), "2026-11-29T22:00:00.000Z");
});
