import {
  DISCOVERY_AREAS,
  DISCOVERY_TOPICS,
  discoveryCatalogSchema,
  discoverySchema,
  type CoarseOrigin,
  type DiscoveryOptions,
} from "./catalog-discovery";
import { publicCatalogQuery } from "./catalog-ui-state";
import type { CatalogQuery } from "./catalog.types";
import { resolveLoginRedirect } from "./login-redirect";

/** Only public selections belong in navigation. Device coordinates never do. */
export type DiscoverySearch = {
  discoveryMode?: DiscoveryOptions["mode"];
  discoveryConcerns?: string;
  discoveryArea?: string;
  discoveryPage?: number;
};
export function normalizeDiscoverySearch(raw: Record<string, unknown>): DiscoverySearch {
  if (!["concerns", "nearby", "regular"].includes(String(raw.discoveryMode))) return {};
  const concerns = readDiscoveryConcerns(raw.discoveryConcerns);
  const area = DISCOVERY_AREAS.find(([code]) => code === raw.discoveryArea)?.[0];
  const page = Number(raw.discoveryPage);
  return {
    discoveryMode: raw.discoveryMode as DiscoveryOptions["mode"],
    discoveryConcerns: concerns.length ? concerns.join(",") : undefined,
    discoveryArea: raw.discoveryMode === "nearby" ? area : undefined,
    discoveryPage: Number.isInteger(page) ? Math.max(1, Math.min(1000, page)) : 1,
  };
}
export function readDiscoveryConcerns(value: unknown): (typeof DISCOVERY_TOPICS)[number][] {
  if (value === undefined || value === "") return [];
  if (typeof value !== "string") throw new Error("지원하는 고민을 선택해주세요.");
  const topics = value.split(",");
  if (
    topics.length > DISCOVERY_TOPICS.length ||
    new Set(topics).size !== topics.length ||
    topics.some((topic) => !DISCOVERY_TOPICS.includes(topic as (typeof DISCOVERY_TOPICS)[number]))
  )
    throw new Error("지원하는 고민을 선택해주세요.");
  return topics as (typeof DISCOVERY_TOPICS)[number][];
}
export function discoveryCatalogFilters(query: CatalogQuery) {
  const { page: _page, size: _size, ...filters } = publicCatalogQuery(query);
  return discoveryCatalogSchema.parse(filters);
}
export function discoveryOptionsFromSearch(
  search: DiscoverySearch,
  catalog: CatalogQuery,
  deviceOrigin: CoarseOrigin | null = null,
): DiscoveryOptions | null {
  const safe = normalizeDiscoverySearch(search);
  if (!safe.discoveryMode) return null;
  const area = DISCOVERY_AREAS.find(([code]) => code === safe.discoveryArea);
  const origin =
    safe.discoveryMode === "nearby"
      ? area
        ? { latitude: area[2], longitude: area[3] }
        : deviceOrigin
      : null;
  if (safe.discoveryMode === "nearby" && !origin) return null;
  return discoverySchema.parse({
    mode: safe.discoveryMode,
    concerns: readDiscoveryConcerns(safe.discoveryConcerns),
    origin,
    page: safe.discoveryPage ?? 1,
    catalog: discoveryCatalogFilters(catalog),
  });
}
export function discoveryNavigation(
  mode: DiscoveryOptions["mode"],
  concerns: readonly string[],
  area: string,
  page = 1,
): DiscoverySearch {
  return normalizeDiscoverySearch({
    discoveryMode: mode,
    discoveryConcerns: concerns.join(","),
    discoveryArea: area,
    discoveryPage: page,
  });
}
export function discoveryFilterChange(
  current: DiscoverySearch,
  previousCatalog: CatalogQuery,
  nextCatalog: CatalogQuery,
): DiscoverySearch {
  const safe = normalizeDiscoverySearch(current);
  return safe.discoveryMode &&
    JSON.stringify(discoveryCatalogFilters(previousCatalog)) !==
      JSON.stringify(discoveryCatalogFilters(nextCatalog))
    ? { ...safe, discoveryPage: 1 }
    : safe;
}

/** Construct the same-site destination from validated public navigation only. */
export function discoveryLoginReturn(catalog: CatalogQuery, search: DiscoverySearch): string {
  const safe = { ...publicCatalogQuery(catalog), ...normalizeDiscoverySearch(search) };
  const query = new URLSearchParams(
    Object.entries(safe)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  return resolveLoginRedirect(`/counselors?${query}`) ?? "/counselors";
}
