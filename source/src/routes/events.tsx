import { createFileRoute, Outlet, type SearchSchemaInput } from "@tanstack/react-router";
import { eventSearch } from "@/lib/site-events";
export const Route = createFileRoute("/events")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => eventSearch(raw),
  component: Outlet,
});
