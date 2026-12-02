import { createFileRoute } from "@tanstack/react-router";
import { QuestionWritePage } from "@/components/questions-view";
export const Route = createFileRoute("/questions/write")({ component: QuestionWritePage });
