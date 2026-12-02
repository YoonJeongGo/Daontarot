import { createFileRoute } from "@tanstack/react-router";
import { ForumModerationPage } from "@/components/community-forum";
export const Route = createFileRoute("/admin_/community")({ component: ForumModerationPage });
