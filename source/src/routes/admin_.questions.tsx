import { createFileRoute } from "@tanstack/react-router";
import { QuestionAdminPage } from "@/components/questions-view";
export const Route = createFileRoute("/admin_/questions")({ component: QuestionAdminPage });
