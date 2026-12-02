import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { QuestionsListPage } from "@/components/questions-view";
import { readQuestionListSearch } from "@/lib/question-list-navigation";
export const Route = createFileRoute("/questions/")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => readQuestionListSearch(raw),
  component: Page,
});
function Page() {
  const filters = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <QuestionsListPage filters={filters} onFilter={(next) => void navigate({ search: next })} />
  );
}
