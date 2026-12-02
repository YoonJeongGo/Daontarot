import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { SettlementStatements } from "@/components/settlement-statements";
import { statementMonth } from "@/lib/settlement-statements";
const currentMonth = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
export const Route = createFileRoute("/settlements")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) => ({
    period: statementMonth.catch(currentMonth()).parse(input.period),
  }),
  component: Page,
  head: () => ({ meta: [{ title: "상담 명세 | 다온신타로" }] }),
});
function Page() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <SettlementStatements
      period={search.period}
      onPeriodChange={(period) => void navigate({ search: { period } })}
    />
  );
}
