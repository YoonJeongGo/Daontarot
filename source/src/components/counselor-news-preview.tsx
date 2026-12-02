import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listNewsFn } from "@/lib/news.functions";
import { useNewsLoad } from "@/lib/use-news-load";
import { CatalogFailure } from "./catalog-ui";

export function CounselorNewsPreview({ counselorId }: { counselorId: string }) {
  const list = useServerFn(listNewsFn);
  const state = useNewsLoad(`counselor-news-preview:${counselorId}`, true, () =>
    list({ data: { query: "", page: 1, counselorId } }),
  );
  return (
    <section id="news" className="space-y-3 scroll-mt-24">
      <h2 className="font-display text-xl font-semibold">소식</h2>
      {state.loading && <p role="status">소식을 불러오는 중이에요.</p>}
      {state.error && <CatalogFailure message={state.error} retry={state.reload} />}
      {state.data &&
        (state.data.items.length ? (
          <ul className="divide-y rounded-xl border">
            {state.data.items.slice(0, 3).map((post) => (
              <li key={post.id} className="p-4">
                <Link
                  to="/news/$postId"
                  params={{ postId: post.id }}
                  className="break-words underline"
                >
                  {post.title}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">아직 소식이 없어요.</p>
        ))}
      <Link to="/news" className="inline-block py-2 text-sm underline">
        전체 소식
      </Link>
    </section>
  );
}
