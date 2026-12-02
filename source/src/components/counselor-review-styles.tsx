import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { REVIEW_STYLES } from "@/lib/review-extensions.types";
import { getCounselorReviewStylesFn } from "@/lib/review-library.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { SupportLoadState } from "./support-ui";

export function CounselorReviewStyles({
  counselorId,
  profileReturn,
}: {
  counselorId: string;
  profileReturn: string;
}) {
  const read = useServerFn(getCounselorReviewStylesFn);
  const state = useCommunityLoad(`counselor-review-styles:${counselorId}`, true, () =>
    read({ data: { counselorId } }),
  );
  const counts = state.data;
  const rated = counts
    ? REVIEW_STYLES.filter((tag) => counts.styles[tag] > 0).sort(
        (left, right) => counts.styles[right] - counts.styles[left],
      )
    : [];
  return (
    <section aria-labelledby="review-styles-heading" className="space-y-3">
      <h2 id="review-styles-heading" className="font-display text-xl font-semibold">
        후기에서 많이 선택한 스타일
      </h2>
      <SupportLoadState {...state} />
      {counts &&
        (rated.length ? (
          <ul className="flex flex-wrap gap-3">
            {rated.map((style) => (
              <li key={style}>
                <Link
                  to="/reviews"
                  search={{
                    tarotistId: counselorId,
                    style,
                    mode: "all",
                    concern: "",
                    page: 1,
                    profileReturn,
                  }}
                  className="inline-flex min-h-11 items-center rounded-lg border border-gold/30 px-3 py-2 underline underline-offset-4"
                >
                  {style} · {counts.styles[style].toLocaleString("ko-KR")}건
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {counts.all ? "아직 후기에서 선택한 스타일이 없어요." : "아직 공개된 후기가 없어요."}
          </p>
        ))}
    </section>
  );
}
