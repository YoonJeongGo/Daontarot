import { createFileRoute } from "@tanstack/react-router";
import { CounselorEventPage } from "@/components/counselor-subscriptions";
export const Route = createFileRoute("/counselor-events/$eventId")({ component: Page });
function Page() {
  return <CounselorEventPage eventId={Route.useParams().eventId} />;
}
