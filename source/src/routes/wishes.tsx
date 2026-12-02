import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { IntentPage } from "@/components/intent-community";
import { intentSearch } from "@/lib/intents";
export const Route = createFileRoute("/wishes")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => intentSearch(raw, "wish"),
  component: Page,
});
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <IntentPage
      kind="wish"
      search={search}
      onChange={(next) => {
        void navigate({ search: next });
      }}
    />
  );
}
