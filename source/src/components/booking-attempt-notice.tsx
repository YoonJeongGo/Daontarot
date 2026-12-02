import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function BookingAttemptNotice({
  message,
  busy,
  onCheck,
  onRetry,
}: {
  message: string;
  busy: boolean;
  onCheck: () => void;
  onRetry?: () => void;
}) {
  return (
    <section role="alert" className="my-4 space-y-3 rounded-xl border p-4">
      <p>{message}</p>
      <p className="text-sm text-muted-foreground">결과를 확인하는 동안 예약 정보를 유지합니다.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={onCheck}>
          접수 결과 확인
        </Button>
        {onRetry && (
          <Button type="button" variant="outline" disabled={busy} onClick={onRetry}>
            같은 예약 다시 접수
          </Button>
        )}
        <Link to="/mypage" className="inline-flex items-center underline">
          내 예약 보기
        </Link>
      </div>
    </section>
  );
}
