import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { QuestionRequestHub } from "@/components/question-recruitment-view";
import { readQwrSearch } from "@/lib/question-recruitment";
export const Route = createFileRoute("/question-requests")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) => readQwrSearch(input),
  component: Page,
});
function Page() {
  const state = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <QuestionRequestHub
      state={state}
      onChange={(search, replace = false) => {
        return navigate({ search, replace });
      }}
    />
  );
}
