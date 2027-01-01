import { DISCOVERY_AREAS, DISCOVERY_TOPICS, type DiscoveryOptions } from "./catalog-discovery";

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
