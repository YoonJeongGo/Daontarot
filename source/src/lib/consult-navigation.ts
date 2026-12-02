import { isValidDateKey, kstParts } from "./booking-slots";
import { defaultStringifySearch } from "@tanstack/router-core";
import { bookingPartySizeSchema } from "./booking-price";
import { normalizeCatalogSearch } from "./catalog-ui-state";
import { normalizeDiscoverySearch, type DiscoverySearch } from "./catalog-discovery-state";
import { homeRankingKind, type HomeRankingKind } from "./community-types";
import { counselorSearchGroup } from "./unified-search";
import type { CatalogQuery } from "./catalog.types";

export type ConsultPartySize = number | "invalid";
export type ConsultSearch = CatalogQuery &
  DiscoverySearch & {
    tarotistId?: string;
    date?: string;
    time?: string;
    partySize?: ConsultPartySize;
    searchGroup?: "all" | "counselors";
    homeRank?: HomeRankingKind;
  };

const counselorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const catalogKeys = [
  "query",
  "region",
  "concern",
  "field",
  "method",
  "online",
  "today",
  "noteSupport",
  "coupons",
  "sort",
  "page",
  "size",
  "consulted",
] as const;
const discoveryKeys = [
  "discoveryMode",
  "discoveryConcerns",
  "discoveryArea",
  "discoveryPage",
] as const;

/** Missing means the existing default; malformed input must require an explicit choice. */
export function parseConsultPartySize(value: unknown): ConsultPartySize | undefined {
  if (value === undefined) return undefined;
  const candidate = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  const parsed = bookingPartySizeSchema.safeParse(candidate);
  return parsed.success ? parsed.data : "invalid";
}

/** Only bounded public selections are retained. Private fields and return URLs are never copied. */
export function parseConsultSearch(
  raw: Record<string, unknown>,
  rawSearch?: string,
): ConsultSearch {
  const result: ConsultSearch = {};
  if (typeof raw.tarotistId === "string" && counselorId.test(raw.tarotistId))
    result.tarotistId = raw.tarotistId;
  if (typeof raw.date === "string" && isValidDateKey(raw.date)) result.date = raw.date;
  if (typeof raw.time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.time))
    result.time = raw.time;

  // TanStack can JSON-parse 1.0, 1e0 or a quoted digit before validateSearch.
  // The actual URL remains authoritative for the lexical value and duplicates.
  let party: unknown = raw.partySize;
  if (rawSearch !== undefined) {
    const values = new URLSearchParams(rawSearch).getAll("partySize");
    if (values.length > 0) party = values.length === 1 ? values[0] : values;
  }
  const partySize = parseConsultPartySize(party);
  if (partySize !== undefined) result.partySize = partySize;

  const publicInput = Object.fromEntries(
    catalogKeys
      .filter((key) => ["string", "number", "boolean"].includes(typeof raw[key]))
      .map((key) => [key, raw[key]]),
  );
  try {
    const catalog = normalizeCatalogSearch(publicInput);
    const defaults = normalizeCatalogSearch({});
    for (const key of catalogKeys) {
      if (
        Object.hasOwn(publicInput, key) &&
        catalog[key] !== undefined &&
        catalog[key] !== defaults[key]
      )
        Object.assign(result, { [key]: catalog[key] });
    }
  } catch {
    // Invalid list context cannot select a different destination or block booking selection.
  }
  try {
    const discovery = normalizeDiscoverySearch(raw);
    for (const key of discoveryKeys) {
      if (discovery[key] !== undefined) Object.assign(result, { [key]: discovery[key] });
    }
  } catch {
    // Keep public booking selections even when a discovery filter is no longer supported.
  }
  const group = counselorSearchGroup(raw.searchGroup);
  if (group) result.searchGroup = group;
  const rank = homeRankingKind(raw.homeRank);
  if (rank) result.homeRank = rank;
  return result;
}

function selectionQuery(search: ConsultSearch): string {
  return defaultStringifySearch(search);
}

export function consultReturn(search: ConsultSearch): string {
  return "/consult" + selectionQuery(parseConsultSearch(search));
}

export type ReserveSearch = Pick<ConsultSearch, "tarotistId" | "date" | "time" | "partySize"> & {
  service?: "chat-trial";
};

/** A booking return carries only bounded public selections shown on the form. */
export function parseReserveSearch(
  raw: Record<string, unknown>,
  rawSearch?: string,
): ReserveSearch {
  const { tarotistId, date, time, partySize } = raw;
  return {
    ...parseConsultSearch({ tarotistId, date, time, partySize }, rawSearch),
    ...(raw.service === "chat-trial" ? { service: "chat-trial" as const } : {}),
  };
}

export function reserveReturn(search: ReserveSearch): string {
  return "/reserve" + selectionQuery(parseReserveSearch(search));
}

/** The selected counselor is the only detail target; callers cannot supply a redirect URL. */
export function consultProfileReturn(search: ConsultSearch): string {
  const { tarotistId, ...selection } = parseConsultSearch(search);
  return tarotistId ? `/counselors/${tarotistId}` + selectionQuery(selection) : "/counselors";
}

/** The calendar pages contain seven days starting today in Korea. */
export function consultPrefillWeekOffset(date: string | null | undefined, now = new Date()) {
  if (!date || !isValidDateKey(date)) return 0;
  const dayDifference =
    (Date.parse(date + "T00:00:00Z") - Date.parse(kstParts(now).dateKey + "T00:00:00Z")) / 86400000;
  return Math.max(0, Math.floor(dayDifference / 7));
}
