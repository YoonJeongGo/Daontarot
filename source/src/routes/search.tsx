import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { UnifiedSearchPage } from "@/components/unified-search";
import { parseSearchNavigation } from "@/lib/unified-search";
export const Route = createFileRoute("/search")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parseSearchNavigation(raw),
  component: Page,
});
function Page() {
  const filters = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <UnifiedSearchPage filters={filters} onFilter={(next) => void navigate({ search: next })} />
  );
}
