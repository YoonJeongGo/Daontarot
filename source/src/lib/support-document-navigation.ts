import type { SupportPurpose } from "./support-types";

export type SupportDocumentSearch = {
  query: string;
  page: number;
  purpose: SupportPurpose | "all";
  open?: string;
};
export type PublicationSearch = Pick<SupportDocumentSearch, "query" | "page" | "open">;
export type PolicySearch = PublicationSearch & { policy?: "terms" | "privacy" | "marketing" };

export function parsePolicySearch(raw: Record<string, unknown>): PolicySearch {
  const result = parsePublicationSearch(raw);
  if (raw.policy === "terms" || raw.policy === "privacy" || raw.policy === "marketing") {
    return { query: "", page: 1, policy: raw.policy };
  }
  return result;
}

export function parsePublicationSearch(raw: Record<string, unknown>): PublicationSearch {
  const { query, page, open } = parseSupportDocumentSearch(raw);
  return { query, page, ...(open ? { open: open.toLowerCase() } : {}) };
}
export function parseSupportDocumentSearch(raw: Record<string, unknown>): SupportDocumentSearch {
  const page = typeof raw.page === "string" && /^\d+$/.test(raw.page) ? Number(raw.page) : raw.page;
  return {
    query: typeof raw.query === "string" ? raw.query.trim().slice(0, 100) : "",
    page:
      typeof page === "number" && Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
    purpose:
      typeof raw.purpose === "string" && ["general", "booking", "onboarding"].includes(raw.purpose)
        ? (raw.purpose as SupportPurpose)
        : "all",
    ...(typeof raw.open === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.open)
      ? { open: raw.open }
      : {}),
  };
}
export function supportDocumentReturn(
  path: "/help" | "/counselor-guide",
  value: SupportDocumentSearch,
) {
  const search = parseSupportDocumentSearch(value);
  const params = new URLSearchParams();
  if (search.query) params.set("query", search.query);
  if (search.page !== 1) params.set("page", String(search.page));
  if (search.purpose !== "all") params.set("purpose", search.purpose);
  if (search.open) params.set("open", search.open);
  return path + (params.size ? `?${params}` : "");
}
