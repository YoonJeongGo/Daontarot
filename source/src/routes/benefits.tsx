import { createFileRoute } from "@tanstack/react-router";
import { BenefitsPage } from "@/components/benefits-center";
import { benefitViewSearch } from "@/lib/benefits";
export const Route = createFileRoute("/benefits")({
  validateSearch: benefitViewSearch,
  component: Page,
});
function Page() {
  const { view, page, noteSupport } = Route.useSearch();
  return (
    <BenefitsPage
      passes={view === "passes"}
      passNotesOnly={noteSupport}
      couponView={view === "coupons"}
      pointPage={view === "points" ? (page ?? 1) : undefined}
    />
  );
}
