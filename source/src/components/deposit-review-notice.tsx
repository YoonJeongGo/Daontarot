import { Link } from "@tanstack/react-router";

export function VerificationDeadline({ verifyBy, now }: { verifyBy: string; now: number }) {
  const cutoff = Date.parse(verifyBy);
  if (!Number.isFinite(cutoff)) return null;
  const time = new Date(cutoff).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Seoul",
  });
  return (
    <p className="text-sm">
      운영자 입금 확인 마감 <time dateTime={verifyBy}>{time}</time> (한국 시간) ·{" "}
      {now >= cutoff
        ? "확인 기한이 지났어요. 상담을 시작하지 않고 입금 내역과 반환 여부를 검토해요."
        : "이때까지 확인되지 않으면 상담을 시작하지 않고 반환 여부를 검토해요."}
    </p>
  );
}

export function DepositReviewNotice({
  flagged,
  cancelled = false,
  expired = false,
}: {
  flagged: boolean;
  cancelled?: boolean;
  expired?: boolean;
}) {
  return (
    <div role={flagged || cancelled ? "alert" : "status"} className="w-full space-y-2 text-sm">
      <p>
        {cancelled
          ? "입금 확인 중에 예약이 취소되었어요. 이미 이체했다면 고객센터에 입금 내역을 알려 주세요."
          : flagged
            ? "입금 내역을 찾기 어려워요. 이체한 시간과 금액을 고객센터에 알려 주세요."
            : expired
              ? "이미 이체한 내역을 고객센터에 알려 주세요."
              : "입금 보고를 접수했어요. 운영자가 실제 입금을 확인하면 예약이 확정돼요."}{" "}
        다시 이체하지 마세요.
      </p>
      <Link
        to="/support"
        search={{ topic: "booking" }}
        className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
      >
        고객센터에 입금·취소 문의
      </Link>
    </div>
  );
}
