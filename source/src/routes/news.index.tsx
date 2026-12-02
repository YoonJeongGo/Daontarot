import { createFileRoute } from "@tanstack/react-router";
import { NewsListPage } from "@/components/counselor-news";
export const Route = createFileRoute("/news/")({ component: NewsListPage });
