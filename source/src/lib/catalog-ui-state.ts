import { catalogQuerySchema } from "./catalog-input";
import type { CatalogQuery } from "./catalog.types";

/** URL state is bounded and normalized without discarding other valid filters. */
export function normalizeCatalogSearch(raw: Record<string, unknown>) {
  const text = (key: string, max: number) =>
    typeof raw[key] === "string" ? raw[key].trim().slice(0, max) : "";
  const integer = Number(raw.page);
  const sorts = ["name", "newest", "price_asc", "reviews", "rating"] as const;
  const query = catalogQuerySchema.parse({
    query: text("query", 80),
    region: text("region", 40),
    // Never turn an invalid long tag into a different, valid prefix tag.
    concern: raw.concern === undefined ? "" : raw.concern,
    field: raw.field === "tarot" ? "tarot" : "all",
    method: raw.method === "booking" ? "booking" : "all",
    online: raw.online === true || raw.online === "true",
    today: raw.today === true || raw.today === "true",
    ...(raw.noteSupport === true || raw.noteSupport === "true" ? { noteSupport: true } : {}),
    coupons: raw.coupons === true || raw.coupons === "true",
    sort: sorts.includes(raw.sort as (typeof sorts)[number]) ? raw.sort : "name",
    page: Number.isInteger(integer) ? Math.max(1, Math.min(1000, integer)) : 1,
    size: 12,
  });
  return {
    ...query,
    ...(raw.consulted === true || raw.consulted === "true" ? { consulted: true as const } : {}),
  };
}

/** Keep the personal URL condition out of public catalog/discovery/search requests. */
export function publicCatalogQuery(raw: CatalogQuery) {
  const { consulted: _consulted, ...query } = normalizeCatalogSearch(raw);
  return query;
}
export function consultedCatalogReturn(raw: CatalogQuery): string {
  const search = normalizeCatalogSearch({ ...raw, consulted: true });
  return (
    "/counselors?" +
    new URLSearchParams(Object.entries(search).map(([key, value]) => [key, String(value)]))
  );
}

export function catalogFilterChange(current: CatalogQuery, patch: CatalogQuery) {
  return normalizeCatalogSearch({ ...current, ...patch, page: 1 });
}
