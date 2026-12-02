import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  searchCounselorQuery,
  unifiedSearchSchema,
  type SearchFilters,
  type SearchGroup,
  type SearchResult,
} from "./unified-search";
import type { CounselorPage } from "./catalog.types";
import { catalogRpcQuery } from "./catalog-input";
import { parseConsultedCatalogResult } from "./catalog-consulted";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
import { withCatalogVacation } from "./catalog-vacation";

type Client = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};
async function search(
  client: unknown,
  filters: SearchFilters,
  actorId?: string,
): Promise<SearchResult> {
  setResponseHeader("Cache-Control", "private, no-store");
  setResponseHeader("Vary", "Authorization");
  if (filters.consulted && !actorId) throw new Error(AUTHENTICATION_REQUIRED_MESSAGE);
  const owner = filters.consulted ? { actorId } : {};
  // Preserve the empty-query policy of unified search. Catalog browsing is a
  // separate entry point, even when counselor-only conditions were supplied.
  if (!filters.query) return { query: "", group: filters.group, groups: [], ...owner };
  const counselorGroup = async (): Promise<SearchGroup> => {
    const query = searchCounselorQuery(filters);
    const result = await (client as Client).rpc(
      filters.consulted ? "list_my_catalog_counselors" : "list_catalog_counselors",
      {
        _query: catalogRpcQuery(query),
      },
    );
    if (result.error || !result.data) throw new Error("검색 결과를 불러오지 못했어요.");
    const page = filters.consulted
      ? parseConsultedCatalogResult(result.data, actorId!, query)
      : (result.data as CounselorPage);
    // Only the preview is shortened. The count and order remain the result of
    // the existing server-side public catalog query, never a browser filter.
    const cards = page.items.map(withCatalogVacation);
    const visible = filters.group === "all" ? cards.slice(0, 3) : cards;
    return {
      kind: "counselors",
      items: visible.map((item) => ({
        id: item.id,
        title: item.name,
        summary: [item.title, item.specialty, item.region]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 180),
        href: `/counselors/${item.id}`,
        private: false,
        vacation: item.vacation,
      })),
      total: page.total,
      page: page.page,
      size: page.size,
    };
  };
  if (filters.group === "counselors") {
    return {
      query: filters.query,
      group: filters.group,
      groups: [await counselorGroup()],
      ...owner,
    };
  }
  const result = await (client as Client).rpc("search_everywhere", {
    _query: filters.query,
    _group: filters.group,
    _page: filters.page,
  });
  if (result.error || !result.data) throw new Error("검색 결과를 불러오지 못했어요.");
  const data = result.data as SearchResult;
  if (filters.group !== "all") return filters.consulted ? { ...data, ...owner } : data;
  const counselors = await counselorGroup();
  return {
    ...data,
    ...owner,
    groups: [counselors, ...data.groups.filter((group) => group.kind !== "counselors")],
  };
}
export const searchPublicFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => unifiedSearchSchema.parse(raw))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return search(await publicSupabase(), data);
  });
export const searchSignedFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => unifiedSearchSchema.parse(raw))
  .handler(({ data, context }) => search(context.supabase, data, context.userId));
