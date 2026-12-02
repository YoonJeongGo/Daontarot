import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { GiftsPage } from "@/components/benefit-gifts-view";
import { parseGiftSearch } from "@/lib/benefit-gifts";
export const Route = createFileRoute("/gifts")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parseGiftSearch(raw),
  component: GiftsPage,
});
