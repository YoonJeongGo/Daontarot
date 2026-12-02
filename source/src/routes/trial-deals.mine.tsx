import { createFileRoute } from "@tanstack/react-router";
import { TrialFlashListPage } from "@/components/trial-flash";
export const Route = createFileRoute("/trial-deals/mine")({
  validateSearch: (search: Record<string, unknown>): { page?: number } => ({
    page: Math.max(1, Math.min(10000, Math.trunc(Number(search.page) || 1))),
  }),
  component: Page,
});
function Page() {
  return <TrialFlashListPage page={Route.useSearch().page} mine />;
}
