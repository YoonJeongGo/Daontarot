import { createFileRoute } from "@tanstack/react-router";
import { PlayDetailPage } from "@/components/play-view";
export const Route = createFileRoute("/play/$contentKey")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): { from?: "home"; recordId?: string; videoId?: string; invalidVideo?: boolean } => ({
    from: raw.from === "home" && raw.videoId === undefined ? "home" : undefined,
    recordId:
      typeof raw.recordId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.recordId)
        ? raw.recordId
        : undefined,
    videoId:
      typeof raw.videoId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.videoId)
        ? raw.videoId
        : undefined,
    invalidVideo:
      raw.videoId !== undefined &&
      !(
        typeof raw.videoId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.videoId)
      )
        ? true
        : undefined,
  }),
  component: Page,
});
function Page() {
  const { contentKey } = Route.useParams();
  const { from, recordId, videoId, invalidVideo } = Route.useSearch();
  return (
    <PlayDetailPage
      contentKey={contentKey}
      fromHome={from === "home" && contentKey === "relationship"}
      recordId={recordId}
      videoId={videoId}
      invalidVideo={invalidVideo}
    />
  );
}
