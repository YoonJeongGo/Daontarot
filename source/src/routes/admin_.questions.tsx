import { createFileRoute } from "@tanstack/react-router";
import { QuestionAdminPage } from "@/components/question-reports";
export const Route = createFileRoute("/admin_/questions")({ component: QuestionAdminPage });
