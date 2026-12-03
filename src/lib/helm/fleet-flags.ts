// src/lib/helm/fleet-flags.ts
// 2026-12-03 (George): facts about our own fleet that two sources tell
// differently. A flag only: nothing is changed on the site, in Sanity or in a
// proposal. George confirms and the line is then removed from this list.
// Internal only, never in anything a client or a supplier sees.

import { plainYachtName } from "./yacht-name";

export type FleetFlag = { yacht: string; since: string; field: string; text: string };

export const FLEET_FLAGS: FleetFlag[] = [
  {
    yacht: "AZUL",
    since: "2026-12-03",
    field: "home port",
    text: "Home port not confirmed: the site says Athens (Alimos), her manager is reported to say Corfu. George confirms it with them. Until then do not quote embarkation, delivery or redelivery fees for her.",
  },
];

const key = (s: string) => plainYachtName(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Flags for the yachts named, each once. */
export function flagsFor(names: (string | null | undefined)[]): FleetFlag[] {
  const said = names.filter((n): n is string => !!n).map((n) => ` ${key(n)} `);
  return FLEET_FLAGS.filter((f) => said.some((s) => s.includes(` ${key(f.yacht)} `)));
}
