import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { LinkModerationPage } from "@/components/link-moderation";
import { parseLinkModerationSearch } from "@/lib/link-moderation";
export const Route = createFileRoute("/admin_/link-reports")({
  ssr: false,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    parseLinkModerationSearch(raw),
  head: () => ({
    meta: [
      { title: "링크 신고 관리 | 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: LinkReportsRoute,
});
function LinkReportsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <LinkModerationPage search={search} onSearch={(value) => void navigate({ search: value })} />
  );
}
