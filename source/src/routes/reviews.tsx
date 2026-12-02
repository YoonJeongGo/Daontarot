import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { PublicReviewLibraryPage } from "@/components/review-library";
import { parseReviewLibrarySearch, type ReviewSearch } from "@/lib/review-library.types";
import { questionReviewReturn } from "@/lib/question-review-navigation";
import { reviewProfileReturn } from "@/lib/review-profile-return";
export const Route = createFileRoute("/reviews")({
  validateSearch: (
    raw: ReviewSearch & { questionReturn?: unknown; profileReturn?: unknown } & SearchSchemaInput,
  ) => {
    const { questionReturn, profileReturn, ...filters } = raw;
    const query = parseReviewLibrarySearch(filters);
    return {
      ...query,
      profileReturn: reviewProfileReturn(profileReturn, query.tarotistId),
      questionReturn: questionReviewReturn(questionReturn),
    };
  },
  component: Reviews,
});
function Reviews() {
  const { questionReturn, profileReturn, ...query } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PublicReviewLibraryPage
      query={query}
      questionReturn={questionReturn}
      profileReturn={profileReturn}
      onQuery={(search, replace) =>
        void navigate({
          replace,
          search: {
            ...search,
            questionReturn,
            profileReturn: search.tarotistId === query.tarotistId ? profileReturn : undefined,
          },
        })
      }
    />
  );
}
