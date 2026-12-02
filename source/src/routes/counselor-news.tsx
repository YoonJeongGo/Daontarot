import { createFileRoute } from "@tanstack/react-router";
import { CounselorNewsPage } from "@/components/counselor-news";
export const Route = createFileRoute("/counselor-news")({ component: CounselorNewsPage });
