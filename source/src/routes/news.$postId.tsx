import { createFileRoute } from "@tanstack/react-router";
import { NewsDetailPage } from "@/components/counselor-news";
export const Route = createFileRoute("/news/$postId")({ component: Page });
function Page() {
  return <NewsDetailPage postId={Route.useParams().postId} />;
}
