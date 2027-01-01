import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { QuestionDetailPage } from "@/components/question-detail";
import { readQuestionListSearch } from "@/lib/question-list-navigation";
export const Route = createFileRoute("/questions/$questionId")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => readQuestionListSearch(raw),
  component: Page,
});
function Page() {
  return (
    <QuestionDetailPage questionId={Route.useParams().questionId} listSearch={Route.useSearch()} />
  );
}
