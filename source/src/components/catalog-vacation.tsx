import type { ReactNode } from "react";
import { formatVacationTime, parseCatalogVacationProjection } from "@/lib/catalog-vacation";

/** Public query projection only; viewing this component never reads or changes a subscription. */
export function CatalogVacationSummary({
  vacation,
  showNone = false,
  children,
}: {
  vacation: unknown;
  showNone?: boolean;
  children?: ReactNode;
}) {
  let checked;
  try {
    checked = parseCatalogVacationProjection(vacation);
  } catch {
    return <p className="break-words text-sm text-muted-foreground">휴가 정보 확인 필요</p>;
  }
  if (checked.state === "none")
    return showNone ? <p className="text-sm text-muted-foreground">예정된 휴가가 없어요.</p> : null;
  return (
    <div
      className="min-w-0 space-y-2 rounded-lg border border-gold/30 p-3 text-sm"
      data-testid="counselor-vacation"
    >
      <p className="font-semibold">{checked.state === "active" ? "휴가 중" : "휴가 예정"}</p>
      <dl className="space-y-1">
        <div className="flex flex-wrap gap-x-2">
          <dt>시작</dt>
          <dd className="min-w-0 break-words">
            <time dateTime={checked.startsAt!}>{formatVacationTime(checked.startsAt!)}</time>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt>복귀 예정</dt>
          <dd className="min-w-0 break-words">
            <time dateTime={checked.endsAt!}>{formatVacationTime(checked.endsAt!)}</time>
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">한국 시간 기준</p>
      {children}
    </div>
  );
}
