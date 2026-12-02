import { createFileRoute } from "@tanstack/react-router";
import { TrialFlashDetailPage } from "@/components/trial-flash";
export const Route = createFileRoute("/trial-deals/$saleId")({
  validateSearch: (search: Record<string, unknown>): { page?: number } => ({
    page: Math.max(1, Math.min(10000, Math.trunc(Number(search.page) || 1))),
  }),
  component: Page,
});
function Page() {
  return <TrialFlashDetailPage saleId={Route.useParams().saleId} page={Route.useSearch().page} />;
}
