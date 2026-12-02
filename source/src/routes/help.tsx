import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { SupportPublicDocuments } from "@/components/support-content";
import { parseSupportDocumentSearch } from "@/lib/support-document-navigation";
export const Route = createFileRoute("/help")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    parseSupportDocumentSearch(raw),
  component: Page,
});
function Page() {
  const searchState = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <SupportPublicDocuments
      kind="faq"
      searchState={searchState}
      onSearchChange={(search, replace) => void navigate({ search, replace })}
    />
  );
}
