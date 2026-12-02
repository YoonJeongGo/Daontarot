import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { FortunePage } from "@/components/fortune-records";
import { parseFortuneSearch } from "@/lib/fortune-navigation";
export const Route = createFileRoute("/fortune")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parseFortuneSearch(raw),
  component: Page,
});
function Page() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <FortunePage
      kind="daily"
      recordId={search.recordId}
      from={search.from}
      onSelect={(recordId, showList) => {
        void navigate({
          search: { recordId, from: search.from },
          hash: showList ? "fortune-list" : "",
        });
      }}
    />
  );
}
