import {
  createFileRoute,
  redirect,
  stripSearchParams,
  type SearchSchemaInput,
} from "@tanstack/react-router";
import { MyReviewLibraryPage } from "@/components/review-library";
import { ownReviewReturn, parseOwnReviewSearch } from "@/lib/review-library.types";

export const Route = createFileRoute("/my-reviews")({
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => parseOwnReviewSearch(raw),
  search: { middlewares: [stripSearchParams({ filter: "all", page: 1 })] },
  beforeLoad: ({ search, location }) => {
    if (location.pathname + location.searchStr !== ownReviewReturn(search)) {
      throw redirect({ to: "/my-reviews", search: parseOwnReviewSearch(search), replace: true });
    }
  },
  component: Page,
});

function Page() {
  const query = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <MyReviewLibraryPage
      query={query}
      onQuery={(search, replace) => void navigate({ search, replace })}
    />
  );
}
