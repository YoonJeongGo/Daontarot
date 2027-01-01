import { createFileRoute } from "@tanstack/react-router";
import { QuestionWritePage } from "@/components/question-editor";
export const Route = createFileRoute("/questions/write")({ component: QuestionWritePage });
