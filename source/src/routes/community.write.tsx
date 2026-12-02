import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { ForumEditorPage } from "@/components/community-forum";
import { forumEditorNavigation } from "@/lib/forum-editor-navigation";
export const Route = createFileRoute("/community/write")({
  component: Page,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => forumEditorNavigation(raw),
});
function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ForumEditorPage
      search={search}
      postId={search.postId}
      onSaved={(postId) => {
        void navigate({ search: { ...search, postId }, replace: true });
      }}
    />
  );
}
