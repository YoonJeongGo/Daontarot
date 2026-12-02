import type { DISCOVERY_TOPICS, PopularTopics } from "@/lib/catalog-discovery";
import { Button } from "./ui/button";

type Topic = (typeof DISCOVERY_TOPICS)[number];
type Props = {
  data: PopularTopics | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  onSelect: (topic: Topic) => void;
};

/** Public fixed-topic projection; arbitrary searches and member counts are never rendered. */
export function CatalogPopularTopics({ data, loading, error, reload, onSelect }: Props) {
  return (
    <section aria-label="최근 인기 고민" className="space-y-2" data-testid="catalog-popular-topics">
      <h2 className="text-sm font-semibold">최근 인기 고민</h2>
      <p className="text-xs text-muted-foreground">
        최근 7일 동안 5명 이상이 선택한 기본 고민이에요. 자유 검색어는 공개하지 않아요.
      </p>
      {loading ? (
        <p role="status" className="text-sm">
          인기 고민을 불러오는 중
        </p>
      ) : error ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>인기 고민을 불러오지 못했어요.</p>
          <Button type="button" variant="outline" size="sm" onClick={reload}>
            인기 고민 다시 불러오기
          </Button>
        </div>
      ) : data ? (
        <>
          {data.computedAt ? (
            <p className="text-xs text-muted-foreground">
              집계 시각:{" "}
              <time dateTime={data.computedAt}>
                {new Date(data.computedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
              </time>{" "}
              (한국 시간)
              <span className="block">
                집계 기간: {data.windowStart} ~ {data.windowEnd}
              </span>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">집계 시각을 확인할 수 없어요.</p>
          )}
          {!data.items.length ? (
            <p className="text-sm text-muted-foreground">아직 인기 주제가 없어요.</p>
          ) : (
            <ol className="flex flex-wrap gap-2" aria-label="인기 고민 순위">
              {data.items.map(({ topic }, index) => (
                <li key={topic} className="min-w-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outlineGold"
                    className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                    onClick={() => onSelect(topic)}
                  >
                    <span className="text-muted-foreground">{index + 1}위</span> {topic}
                  </Button>
                </li>
              ))}
            </ol>
          )}
        </>
      ) : null}
    </section>
  );
}
