import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { FortunePage } from "@/components/fortune-records";
import { parseFortuneRecordId } from "@/lib/fortune-navigation";
export const Route = createFileRoute("/compatibility")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput): { recordId?: string } => ({
    recordId: parseFortuneRecordId(raw.recordId),
  }),
  component: Page,
});
function Page() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <FortunePage
      kind="compatibility"
      recordId={search.recordId}
      onSelect={(recordId) => {
        void navigate({ search: { recordId } });
      }}
    />
  );
}
