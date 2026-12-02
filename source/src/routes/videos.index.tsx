import { createFileRoute } from "@tanstack/react-router";
import { VideoListPage } from "@/components/videos-view";
export const Route = createFileRoute("/videos/")({ component: VideoListPage });
