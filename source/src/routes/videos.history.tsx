import { createFileRoute } from "@tanstack/react-router";
import { VideoHistoryPage } from "@/components/videos-view";
export const Route = createFileRoute("/videos/history")({ component: VideoHistoryPage });
