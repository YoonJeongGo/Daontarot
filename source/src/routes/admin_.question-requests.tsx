import { createFileRoute } from "@tanstack/react-router";
import { AdminQuestionRequestHub } from "@/components/question-recruitment-view";
export const Route = createFileRoute("/admin_/question-requests")({
  component: AdminQuestionRequestHub,
});
