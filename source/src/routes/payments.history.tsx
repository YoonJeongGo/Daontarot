import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { PaymentHistoryPage } from "@/components/payment-history";
import { parsePaymentHistorySearch } from "@/lib/payment-history";

export const Route = createFileRoute("/payments/history")({
  ssr: false,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    parsePaymentHistorySearch(raw),
  head: () => ({
    meta: [{ title: "결제내역 | 다온신타로" }, { name: "robots", content: "noindex" }],
  }),
  component: HistoryRoute,
});
function HistoryRoute() {
  const query = Route.useSearch();
  const navigate = Route.useNavigate();
  return <PaymentHistoryPage query={query} onQuery={(search) => void navigate({ search })} />;
}
