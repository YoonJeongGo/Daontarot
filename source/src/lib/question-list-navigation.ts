import { questionListSchema, type QuestionFilters } from "./questions";

/** The list and detail use the same existing query defaults and bounds. */
export function readQuestionListSearch(raw: Record<string, unknown>): QuestionFilters {
  return questionListSchema.parse({
    query: typeof raw.query === "string" ? raw.query.slice(0, 80) : "",
    kind: ["choice", "text"].includes(String(raw.kind)) ? raw.kind : "all",
    access: raw.access === "public" ? "public" : "all",
    scope: ["mine", "inbox"].includes(String(raw.scope)) ? raw.scope : "all",
    sort: ["popular", "participation"].includes(String(raw.sort)) ? raw.sort : "recent",
    page:
      Number.isInteger(Number(raw.page)) && Number(raw.page) >= 1 && Number(raw.page) <= 10000
        ? Number(raw.page)
        : 1,
  });
}

/** Only known list fields are carried; arbitrary URLs, hashes and auth values are never copied. */
export function questionListHref(search: Record<string, unknown> = {}) {
  const filters = readQuestionListSearch(search);
  const defaults = questionListSchema.parse({});
  const query = new URLSearchParams();
  for (const key of ["query", "kind", "access", "scope", "sort", "page"] as const) {
    if (filters[key] !== defaults[key]) query.set(key, String(filters[key]));
  }
  return "/questions" + (query.size ? `?${query}` : "");
}

export function questionDetailHref(questionId: string, search: Record<string, unknown> = {}) {
  return `/questions/${encodeURIComponent(questionId)}${questionListHref(search).slice("/questions".length)}`;
}
