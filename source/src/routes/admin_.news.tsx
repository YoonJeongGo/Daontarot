import { createFileRoute } from "@tanstack/react-router";
import { NewsModerationPage } from "@/components/counselor-news";
export const Route = createFileRoute("/admin_/news")({ component: NewsModerationPage });
