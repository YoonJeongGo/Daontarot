import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { PublicDocumentLibrary } from "@/components/public-document-library";
import { parsePolicySearch } from "@/lib/support-document-navigation";
export const Route = createFileRoute("/policies")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parsePolicySearch(raw),
  component: Page,
});
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PublicDocumentLibrary
      kind="policy"
      search={search}
      onSearch={(next) => void navigate({ search: next })}
    />
  );
}
