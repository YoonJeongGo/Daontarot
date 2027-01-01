import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RescheduleSlots } from "@/hooks/use-reschedule-slots";

export function OfflineBanner({ isOnline }: { isOnline: boolean }) {
  // 사용자가 오프라인 고정 배너를 수동으로 닫았는지 여부.
  // 다시 온라인이 되었다가 또 오프라인이 되면 자동으로 다시 노출된다.
  const [offlineBannerDismissed, setOfflineBannerDismissed] = useState(false);

  useEffect(() => {
    if (isOnline) setOfflineBannerDismissed(false);
  }, [isOnline]);

  // 오프라인 배너 닫기 버튼 ref + 배너 노출 직전의 포커스 백업.
  // 배너가 열리면 닫기 버튼으로 포커스를 옮기고, 닫히면 원래 포커스로 복원한다.
  const offlineCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  const offlinePreviousFocusRef = useRef<HTMLElement | null>(null);

  // 오프라인 고정 배너가 열려 있을 때 ESC 키로 닫을 수 있게 한다.
  useEffect(() => {
    if (isOnline || offlineBannerDismissed) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOfflineBannerDismissed(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOnline, offlineBannerDismissed]);

  // 배너가 보이는 동안에만 포커스를 닫기 버튼으로 옮기고,
  // 배너가 사라질 때 원래 포커스 위치로 복원한다.
  const offlineBannerVisible = !isOnline && !offlineBannerDismissed;
  // 부드러운 enter/exit 애니메이션을 위해 실제 DOM 마운트 여부와
  // 표시 상태를 분리한다. 표시가 false로 바뀌어도 exit 애니메이션이
  // 끝날 때까지 mounted=true로 두고, 그 후에 unmount 한다.
  const ANIM_MS = 250;
  const [offlineBannerMounted, setOfflineBannerMounted] = useState(offlineBannerVisible);
  const [offlineBannerShown, setOfflineBannerShown] = useState(offlineBannerVisible);
  useEffect(() => {
    if (offlineBannerVisible) {
      setOfflineBannerMounted(true);
      // 다음 프레임에 shown=true 로 전환해 enter 트랜지션을 트리거.
      const raf = window.requestAnimationFrame(() => setOfflineBannerShown(true));
      return () => window.cancelAnimationFrame(raf);
    }
    // 숨김으로 전환: 먼저 shown=false → 트랜지션 종료 후 unmount.
    setOfflineBannerShown(false);
    const id = window.setTimeout(() => setOfflineBannerMounted(false), ANIM_MS);
    return () => window.clearTimeout(id);
  }, [offlineBannerVisible]);

  // Keep the original focus target across a quick hide/show. Each effect
  // supersedes its own pending timer before scheduling a new one.
  useEffect(() => {
    if (offlineBannerVisible && !offlinePreviousFocusRef.current) {
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        focused !== offlineCloseButtonRef.current &&
        focused !== document.body
      )
        offlinePreviousFocusRef.current = focused;
    }
    const timer = window.setTimeout(() => {
      if (offlineBannerVisible) {
        offlineCloseButtonRef.current?.focus();
        return;
      }
      const previous = offlinePreviousFocusRef.current;
      if (previous && document.contains(previous)) previous.focus();
      offlinePreviousFocusRef.current = null;
    }, ANIM_MS);
    return () => window.clearTimeout(timer);
  }, [offlineBannerVisible]);

  if (!offlineBannerMounted) return null;
  return (
    <div
      role="status"
      aria-live="assertive"
      className={`fixed top-0 inset-x-0 z-50 bg-destructive text-destructive-foreground shadow-md transform-gpu transition-all duration-[250ms] ease-out motion-reduce:transition-none ${
        offlineBannerShown ? "translate-y-0 opacity-100" : "-translate-y-full opacity-0"
      }`}
    >
      <div className="container mx-auto relative flex items-center justify-center gap-2 px-10 py-2 text-sm font-medium">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <span>연결이 끊겼습니다. 네트워크 복구 시 자동으로 재개됩니다.</span>
        <button
          type="button"
          ref={offlineCloseButtonRef}
          onClick={() => setOfflineBannerDismissed(true)}
          aria-label="오프라인 알림 닫기"
          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded hover:bg-destructive-foreground/15 transition-colors"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function RescheduleConnectionNotice({
  slots,
  faqHref,
}: {
  slots: RescheduleSlots;
  faqHref: string;
}) {
  const {
    slotsFallback,
    slotsError,
    loadingSlots,
    fetchSlots,
    retryInfo,
    retryCountdown,
    isOnline,
  } = slots;
  return (
    <>
      {slotsFallback && (
        <div
          role="status"
          className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <div className="flex-1 space-y-1">
            <p className="font-medium">
              {slotsError?.kind === "network"
                ? "네트워크 연결을 확인할 수 없어 임시 데이터로 표시 중입니다."
                : slotsError?.kind === "server"
                  ? "가용 시간 서버에 일시적인 문제가 발생해 임시 데이터로 표시 중입니다."
                  : slotsError?.kind === "client"
                    ? "가용 시간 요청이 거부되어 임시 데이터로 표시 중입니다."
                    : "실시간 가용 시간 서버에 연결하지 못해 임시 데이터로 표시 중입니다."}{" "}
              선택 후 한 번 더 확인해주세요.
            </p>
            <p className="text-[11px] text-amber-200/80">
              <span className="font-semibold">원인: </span>
              {slotsError?.kind === "network"
                ? "브라우저에서 서버로 요청을 보내지 못했습니다. Wi‑Fi/셀룰러 연결이 끊겼거나, 방화벽·VPN·광고 차단 확장 프로그램이 요청을 막고 있을 수 있습니다."
                : slotsError?.kind === "server"
                  ? "가용 시간 API 서버에서 5xx 오류를 반환했습니다. 서비스 일시 장애 또는 데이터베이스 응답 지연일 가능성이 높습니다."
                  : slotsError?.kind === "client"
                    ? "요청 형식 또는 권한 문제로 서버가 4xx 오류를 반환했습니다. 예약 정보가 만료되었거나 세션이 끊겼을 수 있습니다."
                    : "응답을 해석하는 중 알 수 없는 문제가 발생했습니다."}
            </p>
            <p className="text-[11px] text-amber-200/80">
              <span className="font-semibold">다음 조치: </span>
              {slotsError?.kind === "network"
                ? "네트워크 연결 상태를 확인하고, VPN/광고 차단을 끈 뒤 ‘다시 시도’를 눌러주세요. 계속 실패하면 잠시 후 다시 접속해 주세요."
                : slotsError?.kind === "server"
                  ? "잠시(약 1~2분) 후 ‘다시 시도’를 눌러 주세요. 문제가 지속되면 다른 시간대에 다시 시도하거나 고객센터로 문의해 주세요."
                  : slotsError?.kind === "client"
                    ? "페이지를 새로고침하거나 다시 로그인한 뒤 시도해 주세요. 동일 오류가 반복되면 고객센터로 문의해 주세요."
                    : "페이지를 새로고침한 뒤 ‘다시 시도’를 눌러 주세요."}
            </p>
            {slotsError && (
              <p className="text-[11px] text-amber-200/70 break-all">
                상세: {slotsError.status ? `HTTP ${slotsError.status} · ` : ""}
                {slotsError.message}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[11px] text-amber-200/80">관련 FAQ:</span>
              <a
                href={faqHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
              >
                예약·결제 FAQ
              </a>
              <a
                href="/help"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-amber-400/30 bg-transparent px-2 py-0.5 text-[11px] font-medium text-amber-100/90 hover:bg-amber-500/15 transition-colors"
              >
                전체 FAQ 보기
              </a>
            </div>
            <div className="rounded border border-amber-400/30 bg-amber-500/10 p-2 space-y-1">
              <p className="text-[11px] font-semibold text-amber-100">예약 변경/취소 안내</p>
              <ul className="text-[11px] text-amber-200/80 list-disc pl-4 space-y-0.5">
                <li>예약 변경은 상담 시작 24시간 전까지 가능합니다.</li>
                <li>
                  예약 취소는 상담 시작 24시간 전까지 가능합니다. 취소 후 결제 내역에서 환불 처리
                  상태를 확인해 주세요.
                </li>
                <li>결제 완료된 예약의 일정 변경은 관리자 승인이 필요합니다.</li>
              </ul>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href={faqHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
                >
                  변경/취소 정책 자세히 보기
                </a>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[11px] text-amber-200/80">문제가 계속되나요?</span>
              <a
                href="/support"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
              >
                문의하기
              </a>
              <a
                href="http://pf.kakao.com/_daontarot/chat"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
              >
                카카오톡 상담
              </a>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchSlots}
            disabled={loadingSlots}
            className="shrink-0 h-7 px-2 text-xs"
          >
            {loadingSlots ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            다시 시도
          </Button>
        </div>
      )}
      {retryInfo && !slotsFallback && (
        <div
          role="status"
          aria-live="polite"
          className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <span className="flex items-center gap-2">
            {isOnline ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <AlertCircle className="h-3 w-3" />
            )}
            <span>
              가용 시간 서버에 다시 연결 중… (시도 {retryInfo.attempt}/{retryInfo.max})
              {!isOnline ? (
                <span className="ml-1 text-muted-foreground/80">
                  · 오프라인 — 연결 복구 시 자동 재개
                </span>
              ) : retryInfo.nextRetryAt && retryCountdown > 0 ? (
                <span className="ml-1 text-muted-foreground/80">
                  · 다음 재시도까지 {retryCountdown}s
                </span>
              ) : retryInfo.nextRetryAt ? (
                <span className="ml-1 text-muted-foreground/80">· 재시도 중…</span>
              ) : null}
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchSlots}
            disabled={!isOnline}
            className="shrink-0 h-7 px-2 text-xs"
          >
            지금 다시 시도
          </Button>
        </div>
      )}
    </>
  );
}
