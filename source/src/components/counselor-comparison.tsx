import { SampleReplies } from "./voice-samples";
import { useRef } from "react";
import { Link } from "@tanstack/react-router";
import type { DiscoverySearch } from "@/lib/catalog-discovery-state";
import { CATALOG_METHODS, type CatalogQuery, type CounselorCard } from "@/lib/catalog.types";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";

export const COUNSELOR_COMPARISON_LIMIT = 3;

const comparisonRows: { label: string; value: (counselor: CounselorCard) => string }[] = [
  { label: "활동 지역", value: (counselor) => counselor.region.trim() || "공개 정보 없음" },
  { label: "전문 분야", value: (counselor) => counselor.specialty.trim() || "공개 정보 없음" },
  {
    label: "이용 방식",
    value: (counselor) =>
      CATALOG_METHODS.filter(({ value }) => counselor.methods.includes(value))
        .map(({ label }) => label)
        .join(" · ") || "공개 정보 없음",
  },
  {
    label: "30분 기준 상담료",
    value: ({ price30min }) =>
      Number.isSafeInteger(price30min) && price30min > 0
        ? `${price30min.toLocaleString("ko-KR")}원`
        : "공개 가격 정보 없음",
  },
  {
    label: "평균 별점",
    value: ({ averageRating }) =>
      averageRating === null ? "평점 없음" : `${averageRating.toFixed(1)} / 5`,
  },
  { label: "후기 수", value: ({ reviewCount }) => `${reviewCount.toLocaleString("ko-KR")}개` },
  {
    label: "상담노트",
    value: ({ noteSupport }) => (noteSupport === true ? "지원" : "공개 지원 정보 없음"),
  },
];

export function CounselorComparison({
  selected,
  search,
  hasResults,
  onRemove,
  onClear,
  focusSearch,
}: {
  selected: CounselorCard[];
  search: CatalogQuery & DiscoverySearch;
  hasResults: boolean;
  onRemove: (id: string) => void;
  onClear: () => void;
  focusSearch: () => void;
}) {
  const selectionStatus = useRef<HTMLParagraphElement>(null);
  const comparisonTitle = useRef<HTMLHeadingElement>(null);
  const count = selected.length;
  const hasSelection = count > 0;
  const restoreFocus = (remaining: number) => {
    if (remaining > 0 || hasResults) selectionStatus.current?.focus();
    else focusSearch();
  };

  return (
    <section
      aria-label="상담사 비교"
      hidden={!hasResults && !hasSelection}
      className="space-y-2 rounded-xl border border-gold/20 bg-card/40 p-3 sm:p-4"
    >
      <p ref={selectionStatus} tabIndex={-1} role="status" className="text-sm">
        {hasSelection
          ? `비교 선택 ${count}명 / 최대 ${COUNSELOR_COMPARISON_LIMIT}명`
          : "비교할 선생님을 2~3명 선택해 주세요."}
      </p>
      <p className="text-sm text-muted-foreground">
        선생님이 직접 쓴 첫 답변과 상담료를 비교해 보세요.
      </p>
      {hasSelection && (
        <>
          <ul aria-label="비교할 선생님" className="flex flex-wrap gap-2">
            {selected.map((counselor) => (
              <li key={counselor.id} className="min-w-0 max-w-full">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`${counselor.name} 비교 선택 해제`}
                  onClick={() => {
                    restoreFocus(count - 1);
                    onRemove(counselor.id);
                  }}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{counselor.name}</span>
                  <span aria-hidden="true">×</span>
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Dialog>
              <DialogTrigger asChild>
                <Button type="button" variant="gold" size="sm" disabled={count < 2}>
                  비교하기
                </Button>
              </DialogTrigger>
              <DialogContent
                className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-3xl overflow-y-auto rounded-lg p-3 motion-reduce:animate-none sm:p-6"
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  comparisonTitle.current?.focus();
                }}
              >
                <DialogTitle ref={comparisonTitle} tabIndex={-1} className="pr-10">
                  선생님 비교
                </DialogTitle>
                <DialogDescription>
                  요금은 선택 당시 기준이에요. 가능한 시간은 선생님 소개에서 확인하세요.
                </DialogDescription>
                <SampleReplies selected={selected} search={search} />
                <table className="w-full table-fixed text-left text-xs sm:text-sm [overflow-wrap:anywhere]">
                  <thead>
                    <tr className="border-b">
                      <th scope="col" className="w-1/4 p-2">
                        비교 항목
                      </th>
                      {selected.map((counselor) => (
                        <th scope="col" key={counselor.id} className="p-2">
                          <Link
                            to="/counselors/$tarotistId"
                            params={{ tarotistId: counselor.id }}
                            search={search}
                            className="underline underline-offset-4"
                          >
                            {counselor.name}
                          </Link>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {comparisonRows.map(({ label, value }) => (
                      <tr key={label} className="border-b last:border-0">
                        <th scope="row" className="p-2 font-medium">
                          {label}
                        </th>
                        {selected.map((counselor) => (
                          <td key={counselor.id} className="p-2">
                            {value(counselor)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DialogContent>
            </Dialog>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                restoreFocus(0);
                onClear();
              }}
            >
              전체 해제
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
