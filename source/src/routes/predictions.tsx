import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { IntentPage } from "@/components/intent-community";
import { intentSearch } from "@/lib/intents";
export const Route = createFileRoute("/predictions")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    intentSearch(raw, "prediction"),
  component: Page,
});
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <IntentPage
      kind="prediction"
      search={search}
      onChange={(next) => {
        void navigate({ search: next });
      }}
    />
  );
}
