import { createFileRoute } from "@tanstack/react-router";
import { ForumDetailPage } from "@/components/community-forum";
export const Route = createFileRoute("/community/post/$postId")({ component: Page });
function Page() {
  return <ForumDetailPage postId={Route.useParams().postId} search={Route.useSearch()} />;
}
