import {
  createFileRoute,
  Outlet,
  useRouterState,
  type SearchSchemaInput,
} from "@tanstack/react-router";
import { SupportHome } from "@/components/support-center";
import { parseSupportTicketSearch } from "@/lib/support-ticket-navigation";
export const Route = createFileRoute("/support")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    parseSupportTicketSearch(raw),
  component: SupportRoute,
});
function SupportRoute() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const search = Route.useSearch();
  return pathname.replace(/\/$/, "") === "/support" ? (
    <SupportHome initialTopic={search.topic} />
  ) : (
    <Outlet />
  );
}
