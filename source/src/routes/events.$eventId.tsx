import { createFileRoute } from "@tanstack/react-router";
import { SiteEventDetailPage } from "@/components/site-events";
import { inviteSearch } from "@/lib/event-invites";
export const Route = createFileRoute("/events/$eventId")({
  validateSearch: inviteSearch,
  component: Page,
});
function Page() {
  const { eventId } = Route.useParams();
  const search = Route.useSearch();
  return <SiteEventDetailPage eventId={eventId} search={search} />;
}
