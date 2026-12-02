import type { PublicReview } from "@/lib/community-types";

/** The server returns complete 24-hour periods at first writing, not a date or schedule. */
export function ReviewElapsed({
  value,
  kind,
}: {
  value: PublicReview["consultationElapsed"];
  kind: "review" | "followup";
}) {
  const days = kind === "followup" ? value?.followupDays : value?.reviewDays;
  if (
    value?.basis !== "elapsed_24h" ||
    typeof days !== "number" ||
    !Number.isSafeInteger(days) ||
    days < 0
  )
    return null;
  return (
    <p className="text-xs text-muted-foreground">
      {days === 0 ? "상담 종료 후 24시간 이내 작성" : `상담 종료 후 ${days}일 경과해 작성`}
    </p>
  );
}
