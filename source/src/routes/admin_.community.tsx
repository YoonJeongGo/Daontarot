import { createFileRoute } from "@tanstack/react-router";
import { ForumModerationPage } from "@/components/forum-moderation";
export const Route = createFileRoute("/admin_/community")({ component: ForumModerationPage });
