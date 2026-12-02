import { createFileRoute, Outlet, type SearchSchemaInput } from "@tanstack/react-router";
import { forumSearch } from "@/lib/forum";
export const Route = createFileRoute("/community")({
  component: Outlet,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => forumSearch(raw),
});
