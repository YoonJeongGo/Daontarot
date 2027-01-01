import { createFileRoute } from "@tanstack/react-router";
import { IntentModerationPage } from "@/components/intent-moderation";
export const Route = createFileRoute("/admin_/intent-moderation")({
  component: IntentModerationPage,
});
