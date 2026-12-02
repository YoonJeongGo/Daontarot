import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { PublicDocumentLibrary } from "@/components/public-document-library";
import { parsePublicationSearch } from "@/lib/support-document-navigation";
export const Route = createFileRoute("/notices")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parsePublicationSearch(raw),
  component: Page,
});
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PublicDocumentLibrary
      kind="notice"
      search={search}
      onSearch={(next) => void navigate({ search: next })}
    />
  );
}
