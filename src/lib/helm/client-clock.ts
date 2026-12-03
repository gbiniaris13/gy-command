// src/lib/helm/client-clock.ts
// 2026-12-03 (George, visitor brief phase A): the client's own time and the
// hours to call or WhatsApp, from the phone number the client gave us. Nothing
// is tracked for it: no IP, no device. When the number does not say one single
// time zone, it says a range; when it says nothing, it shows nothing.
//
// Pure module: relative imports only, no I/O.

import { addDays, clientTimezone, fmtInZone, isValidTz, localDate, zonedToUtc } from "./followup/calendar";

const ATHENS = "Europe/Athens";
const HALF = 30 * 60000;

export type ClientZones = {
  zones: string[]; // one, or the western and eastern edge of a wide country
  how: "set" | "country" | "area" | "range";
  place: string;
};

// One time zone in the whole country (or one that matters to a charter desk).
const SINGLE: Record<string, [string, string]> = {
  "20": ["Africa/Cairo", "Egypt"], "27": ["Africa/Johannesburg", "South Africa"], "30": ["Europe/Athens", "Greece"],
  "31": ["Europe/Amsterdam", "Netherlands"], "32": ["Europe/Brussels", "Belgium"], "33": ["Europe/Paris", "France"],
  "36": ["Europe/Budapest", "Hungary"], "39": ["Europe/Rome", "Italy"], "40": ["Europe/Bucharest", "Romania"],
  "41": ["Europe/Zurich", "Switzerland"], "43": ["Europe/Vienna", "Austria"], "44": ["Europe/London", "United Kingdom"],
  "45": ["Europe/Copenhagen", "Denmark"], "46": ["Europe/Stockholm", "Sweden"], "47": ["Europe/Oslo", "Norway"],
  "48": ["Europe/Warsaw", "Poland"], "49": ["Europe/Berlin", "Germany"], "57": ["America/Bogota", "Colombia"],
  "60": ["Asia/Kuala_Lumpur", "Malaysia"], "63": ["Asia/Manila", "Philippines"], "65": ["Asia/Singapore", "Singapore"],
  "66": ["Asia/Bangkok", "Thailand"], "81": ["Asia/Tokyo", "Japan"], "82": ["Asia/Seoul", "South Korea"],
  "84": ["Asia/Ho_Chi_Minh", "Vietnam"], "86": ["Asia/Shanghai", "China"], "90": ["Europe/Istanbul", "Turkey"],
  "91": ["Asia/Kolkata", "India"], "92": ["Asia/Karachi", "Pakistan"],
  "212": ["Africa/Casablanca", "Morocco"], "216": ["Africa/Tunis", "Tunisia"], "234": ["Africa/Lagos", "Nigeria"], "254": ["Africa/Nairobi", "Kenya"],
  "350": ["Europe/Gibraltar", "Gibraltar"], "352": ["Europe/Luxembourg", "Luxembourg"], "353": ["Europe/Dublin", "Ireland"],
  "354": ["Atlantic/Reykjavik", "Iceland"], "355": ["Europe/Tirane", "Albania"], "356": ["Europe/Malta", "Malta"], "357": ["Asia/Nicosia", "Cyprus"],
  "358": ["Europe/Helsinki", "Finland"], "359": ["Europe/Sofia", "Bulgaria"], "370": ["Europe/Vilnius", "Lithuania"],
  "371": ["Europe/Riga", "Latvia"], "372": ["Europe/Tallinn", "Estonia"], "377": ["Europe/Monaco", "Monaco"], "380": ["Europe/Kyiv", "Ukraine"],
  "381": ["Europe/Belgrade", "Serbia"], "385": ["Europe/Zagreb", "Croatia"], "386": ["Europe/Ljubljana", "Slovenia"],
  "420": ["Europe/Prague", "Czechia"], "421": ["Europe/Bratislava", "Slovakia"], "852": ["Asia/Hong_Kong", "Hong Kong"], "886": ["Asia/Taipei", "Taiwan"],
  "961": ["Asia/Beirut", "Lebanon"], "962": ["Asia/Amman", "Jordan"], "965": ["Asia/Kuwait", "Kuwait"], "966": ["Asia/Riyadh", "Saudi Arabia"],
  "968": ["Asia/Muscat", "Oman"], "971": ["Asia/Dubai", "United Arab Emirates"], "972": ["Asia/Jerusalem", "Israel"], "973": ["Asia/Bahrain", "Bahrain"], "974": ["Asia/Qatar", "Qatar"],
};

// Wide countries: the western and the eastern edge.
const WIDE: Record<string, [string, string, string]> = {
  "1": ["America/Los_Angeles", "America/New_York", "United States or Canada"],
  "7": ["Europe/Moscow", "Asia/Vladivostok", "Russia or Kazakhstan"],
  "34": ["Atlantic/Canary", "Europe/Madrid", "Spain"],
  "351": ["Atlantic/Azores", "Europe/Lisbon", "Portugal"],
  "52": ["America/Tijuana", "America/Cancun", "Mexico"],
  "54": ["America/Argentina/Buenos_Aires", "America/Argentina/Buenos_Aires", "Argentina"],
  "55": ["America/Manaus", "America/Sao_Paulo", "Brazil"],
  "56": ["America/Santiago", "America/Santiago", "Chile"],
  "61": ["Australia/Perth", "Australia/Sydney", "Australia"],
  "62": ["Asia/Jakarta", "Asia/Jayapura", "Indonesia"],
  "64": ["Pacific/Auckland", "Pacific/Auckland", "New Zealand"],
};

// Mexico: the two-digit cities and the well-known three-digit areas.
const MX: Record<string, [string, string]> = {
  "55": ["America/Mexico_City", "Mexico City"], "56": ["America/Mexico_City", "Mexico City"], "33": ["America/Mexico_City", "Guadalajara"],
  "81": ["America/Monterrey", "Monterrey"], "222": ["America/Mexico_City", "Puebla"], "442": ["America/Mexico_City", "Queretaro"],
  "999": ["America/Merida", "Merida"], "998": ["America/Cancun", "Cancun"], "984": ["America/Cancun", "Playa del Carmen"],
  "664": ["America/Tijuana", "Tijuana"], "624": ["America/Mazatlan", "Los Cabos"],
};
// Australia: the fixed-line areas; mobiles (4) stay a range.
const AU: Record<string, [string, string]> = {
  "2": ["Australia/Sydney", "New South Wales"], "3": ["Australia/Melbourne", "Victoria"], "7": ["Australia/Brisbane", "Queensland"], "8": ["Australia/Perth", "Western Australia"],
};
// +1 codes the follow-up engine does not list: Canada and the islands.
const NANP: Record<string, [string, string]> = {};
const nanp = (tz: string, place: string, codes: string) => codes.split(" ").forEach((c) => (NANP[c] = [tz, place]));
nanp("America/Toronto", "Ontario", "416 437 647 905 289 365 613 343 519 226 548 705 249");
nanp("America/Toronto", "Quebec", "514 438 450 579 418 581 819 873");
nanp("America/Vancouver", "British Columbia", "604 778 236 250 672");
nanp("America/Edmonton", "Alberta", "403 587 780 825");
nanp("America/Winnipeg", "Manitoba", "204 431");
nanp("America/Halifax", "Nova Scotia", "902 782");
nanp("America/Nassau", "Bahamas", "242"); nanp("Atlantic/Bermuda", "Bermuda", "441"); nanp("America/Cayman", "Cayman Islands", "345");
nanp("America/Tortola", "British Virgin Islands", "284"); nanp("America/Puerto_Rico", "Puerto Rico", "787 939");
// Codes that cross a time zone border inside the state: the two edges.
const SPLIT: Record<string, [string, string]> = {
  "208": ["America/Los_Angeles", "America/Denver"], "986": ["America/Los_Angeles", "America/Denver"], "541": ["America/Los_Angeles", "America/Denver"],
  "605": ["America/Denver", "America/Chicago"], "701": ["America/Denver", "America/Chicago"], "308": ["America/Denver", "America/Chicago"],
  "620": ["America/Denver", "America/Chicago"], "785": ["America/Denver", "America/Chicago"], "915": ["America/Denver", "America/Denver"],
  "850": ["America/Chicago", "America/New_York"], "812": ["America/Chicago", "America/New_York"], "930": ["America/Chicago", "America/New_York"],
  "219": ["America/Chicago", "America/Chicago"], "270": ["America/Chicago", "America/New_York"], "364": ["America/Chicago", "America/New_York"],
  "931": ["America/Chicago", "America/New_York"], "906": ["America/Chicago", "America/New_York"], "423": ["America/Chicago", "America/New_York"],
};
// Eastern codes, so that an unknown +1 code is a range and never "New York".
const EASTERN = new Set(("201 202 203 207 212 215 216 220 223 227 229 231 234 239 240 248 252 260 267 269 272 276 283 301 302 304 305 313 315 317 321 324 326 329 330 332 336 339 347 351 352 386 401 404 407 410 412 413 419 434 440 443 445 463 470 472 475 478 484 508 513 516 517 518 540 551 561 567 570 571 574 582 585 586 603 606 607 609 610 614 616 617 624 631 640 645 646 656 667 678 679 680 681 686 689 703 704 706 716 717 718 724 727 728 732 734 740 743 754 757 762 765 770 771 772 774 781 786 802 803 804 810 813 814 821 826 828 835 838 839 843 845 848 854 856 857 859 860 861 862 863 864 865 878 904 908 910 912 914 917 919 929 937 941 943 947 948 954 959 973 978 980 984 989").split(" "));

const city = (tz: string) => (tz.split("/").pop() ?? tz).replace(/_/g, " ");

/** International digits, without the plus. Null when the country is not clear. */
export function intlDigits(phone: string | null | undefined): string | null {
  const first = (phone ?? "").split(/[,;/]|\bor\b/i)[0];
  const d = first.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d.slice(1).length >= 8 ? d.slice(1) : null;
  if (d.startsWith("00")) return d.slice(2).length >= 8 ? d.slice(2) : null;
  if (/^1[2-9]\d{9}$/.test(d)) return d;
  // Ten digits with a real North American area code: typed without the country.
  if (/^[2-9]\d{9}$/.test(d) && usArea(d.slice(0, 3))) return `1${d}`;
  return null;
}

function usArea(code: string): [string[], string] | null {
  if (NANP[code]) return [[NANP[code][0]], NANP[code][1]];
  if (SPLIT[code]) return [SPLIT[code][0] === SPLIT[code][1] ? [SPLIT[code][0]] : SPLIT[code], "United States"];
  if (EASTERN.has(code)) return [["America/New_York"], "United States"];
  const c = clientTimezone(null, `+1${code}5550000`);
  return c.tz !== "America/New_York" ? [[c.tz], "United States"] : null;
}

export function clientZones(storedTz: string | null | undefined, phone: string | null | undefined): ClientZones | null {
  if (storedTz && isValidTz(storedTz)) return { zones: [storedTz], how: "set", place: city(storedTz) };
  const d = intlDigits(phone);
  if (!d) return null;
  if (d.startsWith("1")) {
    const a = usArea(d.slice(1, 4));
    if (a) return { zones: a[0], how: a[0].length > 1 ? "range" : "area", place: a[0].length > 1 ? a[1] : `${city(a[0][0])} time, ${a[1]}` };
    return { zones: WIDE["1"].slice(0, 2), how: "range", place: WIDE["1"][2] };
  }
  if (d.startsWith("52")) {
    const n = d.slice(2).replace(/^1(?=\d{10}$)/, ""); // the old mobile "1"
    const hit = MX[n.slice(0, 2)] ?? MX[n.slice(0, 3)];
    if (hit) return { zones: [hit[0]], how: "area", place: hit[1] };
  }
  if (d.startsWith("61") && AU[d[2]]) return { zones: [AU[d[2]][0]], how: "area", place: AU[d[2]][1] };
  for (const len of [3, 2, 1]) {
    const code = d.slice(0, len);
    if (SINGLE[code]) return { zones: [SINGLE[code][0]], how: "country", place: SINGLE[code][1] };
    const w = WIDE[code];
    if (w) return w[0] === w[1] ? { zones: [w[0]], how: "country", place: w[2] } : { zones: [w[0], w[1]], how: "range", place: w[2] };
  }
  return null;
}

/** The first stretch of Athens 09:00-22:00 where it is 09:00-20:00 in every
 *  zone, from now on; today, else tomorrow. */
export function contactWindow(zones: string[], nowMs: number): { day: "today" | "tomorrow"; athens: string; client: string } | null {
  const today = localDate(nowMs, ATHENS);
  for (const [i, day] of [today, addDays(today, 1)].entries()) {
    const from = Math.ceil(Math.max(zonedToUtc(day, "09:00", ATHENS), nowMs) / HALF) * HALF;
    const to = zonedToUtc(day, "22:00", ATHENS);
    let a: number | null = null;
    let b = 0;
    for (let t = from; t < to; t += HALF) {
      const ok = zones.every((z) => { const h = fmtInZone(t, z).slice(11); return h >= "09:00" && h < "20:00"; });
      if (ok) { if (a === null) a = t; b = t + HALF; } else if (a !== null) break;
    }
    if (a !== null && b - a >= HALF) {
      const h = (x: number, z: string) => fmtInZone(x, z).slice(11);
      return { day: i === 0 ? "today" : "tomorrow", athens: `${h(a, ATHENS)}-${h(b, ATHENS)}`, client: `${h(a, zones[0])}-${h(b, zones[0])}` };
    }
  }
  return null;
}

export type ClientClock = { now: string; place: string; how: ClientZones["how"]; window: ReturnType<typeof contactWindow> };

export function clientClock(z: ClientZones | null, nowMs: number): ClientClock | null {
  if (!z) return null;
  const t = z.zones.map((tz) => fmtInZone(nowMs, tz).slice(11));
  return { now: t.length > 1 && t[0] !== t[1] ? `${t[0]} to ${t[1]}` : t[0], place: z.place, how: z.how, window: contactWindow(z.zones, nowMs) };
}

export const HOW_LABEL: Record<ClientZones["how"], string> = {
  set: "time zone set on this card",
  country: "from the phone's country",
  area: "from the phone's area code, the person may be elsewhere",
  range: "this number covers more than one time zone",
};
