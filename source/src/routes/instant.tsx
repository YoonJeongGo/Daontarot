import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { InstantPage } from "@/components/instant-consult";
import { z } from "zod";
export const Route = createFileRoute("/instant")({
  ssr: false,
  component: Page,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => ({
    counselorId: z.string().uuid().safeParse(raw.counselorId).data,
  }),
  head: () => ({
    meta: [{ title: "실시간 상담 | 다온신타로" }, { name: "robots", content: "noindex,nofollow" }],
  }),
});
function Page() {
  return <InstantPage counselorId={Route.useSearch().counselorId} />;
}
