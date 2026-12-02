import { createFileRoute } from "@tanstack/react-router";
import { PlayAdminPage } from "@/components/play-view";
export const Route = createFileRoute("/admin_/content")({ component: PlayAdminPage });
