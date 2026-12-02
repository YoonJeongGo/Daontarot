import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { CounselorGuidePage } from "@/components/support-faq-browser";
import { parseSupportDocumentSearch } from "@/lib/support-document-navigation";
export const Route = createFileRoute("/counselor-guide")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    parseSupportDocumentSearch(raw),
  head: () => ({
    meta: [
      { title: "상담사 업무 안내 — 다온신타로" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: Page,
});
function Page() {
  const searchState = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <CounselorGuidePage
      searchState={searchState}
      onSearchChange={(search, replace) => void navigate({ search, replace })}
    />
  );
}
