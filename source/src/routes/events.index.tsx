import { createFileRoute } from "@tanstack/react-router";
import { SiteEventsPage } from "@/components/site-events";
export const Route = createFileRoute("/events/")({ component: Page });
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <SiteEventsPage search={search} onSearch={(next) => void navigate({ search: next })} />;
}
