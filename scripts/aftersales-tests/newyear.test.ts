// Run: npx tsx --test scripts/aftersales-tests/newyear.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rawTouches, type Charter, type Person } from "../../src/lib/aftersales/plan";
import { baseText } from "../../src/lib/aftersales/templates";
import { checkAfterSales } from "../../src/lib/aftersales/validate";
import { groupsOpen } from "../../src/lib/aftersales/newyear";
import { greetingCard } from "../../src/lib/lighthouse-card";

const p: Person = { email: "sam@example.org", first_name: "Sam", name_source: "record", full_name: "Sam Field", role: "lead", dob: null, country: "US" };
const c: Charter = {
  key: "req:1", cabin_id: null, request_id: "1", vessel: "Sea Test", vessel_type: "", from: "2027-06-18", to: "2027-06-25",
  port_from: null, port_to: null, area: "Saronic", lead_email: p.email, lead_first_name: "Sam", via_advisor: false, white_label: false,
  people: [p], problem: { on: false, note: "", at: null, resolved_at: null, overdue: false },
};
const all = { new_year_partners_2027: "x", new_year_clients_2027: "x" };

test("nothing leaves unless switched on, live, on 1 to 3 January, at its hour, for that very year", () => {
  assert.deepEqual(groupsOpen({ mode: "live", auto: {} }, "2027-01-01", 15), []);
  assert.deepEqual(groupsOpen({ mode: "test", auto: all }, "2027-01-01", 15), []);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2026-12-31", 15), []);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2027-01-04", 15), []);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2028-01-01", 15), []);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2027-01-01", 7), []);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2027-01-01", 8), ["partners"]);
  assert.deepEqual(groupsOpen({ mode: "live", auto: all }, "2027-01-02", 14), ["partners", "clients"]);
  assert.deepEqual(groupsOpen({ mode: "live", auto: { new_year_partners_2027: "x" } }, "2027-01-01", 15), ["partners"]);
});

test("every client gets it, whatever the country; an advisor and a New Year charter do not", () => {
  const has = (x: Charter) => rawTouches(x, "2026-12-25").some((t) => t.kind === "new_year" && t.due === "2027-01-01" && t.expires === "2027-01-03");
  assert.ok(has(c));
  assert.ok(has({ ...c, people: [{ ...p, country: "GB" }] }));
  assert.ok(!has({ ...c, people: [{ ...p, role: "advisor" }] }));
  assert.ok(!has({ ...c, from: "2026-12-28", to: "2027-01-04" }));
});

test("the wish passes the rules, names the year, no yacht, nothing to sell", () => {
  for (let v = 0; v < 9; v++) {
    const d = baseText("new_year", c, p, { variant: v, due: "2027-01-01" });
    assert.deepEqual(checkAfterSales("new_year", d, { greeting: "Dear Sam,", fullName: p.full_name }), [], d.body);
    assert.match(d.body, /2027/);
    assert.doesNotMatch(d.body, /Sea Test|charter|Christmas/i);
  }
});

test("the two New Year cards carry their own print, and a Greek card its own line", () => {
  const client = greetingCard({ kind: "client_new_year", subject: "s", body: "b" });
  const partner = greetingCard({ kind: "partner_new_year", subject: "s", body: "b", eyebrow: "Για τη νέα χρονιά" });
  assert.match(client, /client-new-year-v1\.jpg/);
  assert.match(partner, /partner-new-year-v1\.jpg/);
  assert.match(partner, /Για τη νέα χρονιά/);
  for (const f of ["client-new-year-v1.jpg", "partner-new-year-v1.jpg"]) assert.ok(fs.existsSync(`public/cards/${f}`));
});
