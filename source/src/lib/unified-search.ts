import { z } from "zod";
import { catalogQuerySchema } from "./catalog-input";
import { catalogFilterChange, publicCatalogQuery } from "./catalog-ui-state";

export const SEARCH_GROUPS = {
  all: "전체",
  counselors: "상담사",
  community: "커뮤니티",
  questions: "고민 Q&A",
  news: "소식",
} as const;
export const unifiedSearchSchema = z
  .object({
    // Selection only. The actor always comes from the authenticated server context.
    consulted: z.literal(true).optional(),
    // Counselor-only conditions; other groups keep their own search semantics.
    region: catalogQuerySchema.shape.region.removeDefault().optional(),
    concern: catalogQuerySchema.shape.concern.removeDefault().optional(),
    field: catalogQuerySchema.shape.field.removeDefault().optional(),
    method: catalogQuerySchema.shape.method.removeDefault().optional(),
    online: catalogQuerySchema.shape.online.removeDefault().optional(),
    today: catalogQuerySchema.shape.today.removeDefault().optional(),
    noteSupport: catalogQuerySchema.shape.noteSupport,
    coupons: catalogQuerySchema.shape.coupons.removeDefault().optional(),
    sort: catalogQuerySchema.shape.sort.removeDefault().optional(),
    query: z.string().trim().max(80).default(""),
    group: z.enum(["all", "counselors", "community", "questions", "news"]).default("all"),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict()
  .refine((v) => v.group !== "all" || v.page === 1);
export type SearchFilters = z.infer<typeof unifiedSearchSchema>;
export type SearchKind = Exclude<SearchFilters["group"], "all">;
export type SearchItem = {
  id: string;
  title: string;
  summary: string;
  href: string;
  private: boolean;
  /** Present only on counselor results; other public/private groups are unchanged. */
  vacation?: import("./catalog-vacation").CatalogVacation;
};
export type SearchGroup = {
  kind: SearchKind;
  items: SearchItem[];
  total: number;
  page: number;
  size: number;
};
export type SearchResult = {
  query: string;
  group: SearchFilters["group"];
  groups: SearchGroup[];
  actorId?: string;
};

export function parseSearchNavigation(raw: Record<string, unknown>): SearchFilters {
  const group = Object.hasOwn(SEARCH_GROUPS, String(raw.group))
    ? (raw.group as SearchFilters["group"])
    : "all";
  const page = Number(raw.page);
  return unifiedSearchSchema.parse({
    ...(raw.consulted === true || raw.consulted === "true" ? { consulted: true } : {}),
    ...Object.fromEntries(
      Object.entries(publicCatalogQuery(raw)).filter(
        ([key]) => key !== "query" && key !== "page" && key !== "size" && Object.hasOwn(raw, key),
      ),
    ),
    query: typeof raw.query === "string" ? raw.query.slice(0, 80) : "",
    group,
    page: group !== "all" && Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  });
}

/** Exact stored tags only; a concern change resets the destination page. */
export function searchConcernDestination(filters: SearchFilters, concern: string) {
  return catalogFilterChange(filters, { concern });
}
/** The same query shape and page size as the public counselor catalog. */
export function searchCounselorQuery(filters: SearchFilters) {
  return publicCatalogQuery({ ...filters, page: filters.group === "all" ? 1 : filters.page });
}

export function unifiedSearchHref(filters: SearchFilters): string {
  return (
    "/search?" +
    new URLSearchParams(
      Object.entries(unifiedSearchSchema.parse(filters)).map(([key, value]) => [
        key,
        String(value),
      ]),
    )
  );
}

/** Fixed group marker plus flat catalog state; no caller-supplied destination URL. */
export function counselorSearchGroup(value: unknown): "all" | "counselors" | undefined {
  return value === "all" || value === "counselors" ? value : undefined;
}
export function searchCounselorReturn(raw: Record<string, unknown>): string | undefined {
  const group = counselorSearchGroup(raw.searchGroup);
  if (!group) return undefined;
  try {
    const filters = parseSearchNavigation({ ...raw, group });
    if (!filters.query) return undefined;
    return unifiedSearchHref(filters);
  } catch {
    return undefined;
  }
}

export function safeSearchHref(
  item: SearchItem,
  kind: SearchKind,
  filters?: SearchFilters,
): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item.id)) return null;
  const prefix = {
    counselors: "/counselors/",
    community: "/community/post/",
    questions: "/questions/",
    news: "/news/",
  }[kind];
  if (item.href !== prefix + item.id) return null;
  if (kind !== "counselors" || !filters) return item.href;
  const query = new URLSearchParams(
    Object.entries(searchCounselorQuery(filters)).map(([key, value]) => [key, String(value)]),
  );
  query.set("searchGroup", filters.group === "all" ? "all" : "counselors");
  if (filters.consulted) query.set("consulted", "true");
  return item.href + "?" + query;
}
