import { createFileRoute } from "@tanstack/react-router";
import { VideoDetailPage } from "@/components/videos-view";
export const Route = createFileRoute("/videos/$videoId")({ component: Page });
function Page() {
  const { videoId } = Route.useParams();
  return <VideoDetailPage videoId={videoId} />;
}
