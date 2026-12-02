import { createFileRoute } from "@tanstack/react-router";
import { ForumListPage } from "@/components/community-forum";
export const Route = createFileRoute("/community/")({ component: Page });
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ForumListPage
      search={search}
      onChange={(next) => {
        void navigate({ search: next });
      }}
    />
  );
}
