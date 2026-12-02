import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { SettlementStatements } from "@/components/settlement-statements";
import { statementMonth } from "@/lib/settlement-statements";
const currentMonth = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
export const Route = createFileRoute("/admin_/settlements")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) => ({
    period: statementMonth.catch(currentMonth()).parse(input.period),
  }),
  component: Page,
  head: () => ({ meta: [{ title: "명세 검토 | 다온신타로" }] }),
});
function Page() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <SettlementStatements
      manage
      period={search.period}
      onPeriodChange={(period) => void navigate({ search: { period } })}
    />
  );
}
