import { createFileRoute } from "@tanstack/react-router";
import { VideoAdminPage } from "@/components/videos-view";
export const Route = createFileRoute("/admin_/videos")({ component: VideoAdminPage });
