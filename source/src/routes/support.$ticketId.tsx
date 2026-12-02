import { createFileRoute } from "@tanstack/react-router";
import { SupportTicketPage } from "@/components/support-center";
export const Route = createFileRoute("/support/$ticketId")({ component: TicketRoute });
function TicketRoute() {
  return <SupportTicketPage ticketId={Route.useParams().ticketId} />;
}
