import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { presenceLabel, safeCounselorPhoto } from "@/lib/community-types";
import type { CatalogQuery, CounselorCard } from "@/lib/catalog.types";
import type { DiscoverySearch } from "@/lib/catalog-discovery-state";
import { trialFlashPhases } from "@/lib/trial-flash";
import { TrialFlashCountdown } from "./trial-flash-countdown";
import { CatalogVacationSummary } from "./catalog-vacation";

export const catalogFieldClass =
  "w-full min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm";

export function CatalogFailure({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-xl border border-destructive/40 p-4 text-sm">
      <p>{message}</p>
      {message.includes("다시 로그인") && (
        <Button variant="gold" size="sm" asChild>
          <Link to="/login">로그인</Link>
        </Button>
      )}
      {retry && (
        <Button variant="outlineGold" size="sm" onClick={retry}>
          다시 시도
        </Button>
      )}
    </div>
  );
}

export function CounselorCatalogCard({
  counselor,
  search,
  anchorPrefix = "counselor",
  actions,
}: {
  counselor: CounselorCard;
  search?: CatalogQuery & DiscoverySearch;
  anchorPrefix?: "counselor" | "discovery-counselor";
  actions?: ReactNode;
}) {
  const photo = safeCounselorPhoto(counselor.photoUrl);
  return (
    <article
      id={search ? `${anchorPrefix}-${counselor.id}` : undefined}
      className="scroll-mt-24 min-w-0 space-y-3 rounded-2xl border border-gold/20 bg-card/40 p-5"
    >
      <div className="flex items-start gap-3">
        {photo && (
          <img
            src={photo}
            alt={`${counselor.name} 선생님`}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="h-14 w-14 shrink-0 rounded-full object-cover"
          />
        )}
        <div className="min-w-0">
          <h3 className="break-words font-display text-lg font-semibold">
            <Link
              to="/counselors/$tarotistId"
              params={{ tarotistId: counselor.id }}
              search={search}
              className="underline-offset-4 hover:underline"
            >
              {counselor.name}
            </Link>
          </h3>
          <p className="break-words text-sm text-muted-foreground">
            {counselor.title || counselor.specialty}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="rounded-full border border-gold/20 px-2 py-1">타로 · 예약 상담</span>
        {counselor.noteSupport === true && (
          <span className="rounded-full border px-2 py-1">상담노트 지원</span>
        )}
        {counselor.region && (
          <span className="rounded-full border px-2 py-1">활동 지역 {counselor.region}</span>
        )}
        <span className="rounded-full border px-2 py-1">{presenceLabel[counselor.presence]}</span>
        {counselor.todayAvailable && (
          <span className="rounded-full border border-gold/30 px-2 py-1 text-gold">
            오늘 예약 가능
          </span>
        )}
      </div>
      <CatalogVacationSummary vacation={counselor.vacation}>
        <Link
          to="/counselors/$tarotistId"
          params={{ tarotistId: counselor.id }}
          search={search}
          hash="vacation"
          className="inline-block underline underline-offset-4"
        >
          휴가 일정 보기
        </Link>
      </CatalogVacationSummary>
      <p className="text-sm">
        30분 기준 <strong>{counselor.price30min.toLocaleString("ko-KR")}원</strong>
      </p>
      <p className="text-sm text-muted-foreground">
        {counselor.averageRating === null
          ? "아직 후기가 없어요."
          : `평균 ${Number(counselor.averageRating).toFixed(1)} / 5 · 후기 ${counselor.reviewCount}개`}
      </p>
      {counselor.trialFlash && (
        <a
          className="block space-y-1 rounded-lg border border-gold/30 p-3 text-sm"
          href={`/trial-deals/${counselor.trialFlash.id}`}
        >
          <span className="block font-semibold">
            시험 특가 {counselor.trialFlash.trialPrice.toLocaleString("ko-KR")}원
            {counselor.trialFlash.discountPercent !== null &&
              ` · ${counselor.trialFlash.discountPercent}% 할인`}
          </span>
          <span className="block">
            {trialFlashPhases[counselor.trialFlash.phase]} · 남은 수량{" "}
            {counselor.trialFlash.remaining}개
          </span>
          <TrialFlashCountdown
            key={counselor.trialFlash.serverTime}
            sale={counselor.trialFlash}
            serverTime={counselor.trialFlash.serverTime}
          />
        </a>
      )}
      {counselor.coupon && (
        <Link
          className="block rounded-lg border border-gold/30 p-3 text-sm"
          to="/counselors/$tarotistId"
          params={{ tarotistId: counselor.id }}
          search={search}
          hash="coupons"
        >
          시험 쿠폰 {counselor.coupon.discountAmount.toLocaleString()}원 · 쿠폰 시험가{" "}
          {counselor.coupon.trialPrice.toLocaleString()}원
        </Link>
      )}
      {counselor.concernTags.length > 0 && (
        <p className="break-words text-xs text-muted-foreground">
          {counselor.concernTags.slice(0, 3).join(" · ")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outlineGold" size="sm" asChild>
          <Link to="/counselors/$tarotistId" params={{ tarotistId: counselor.id }} search={search}>
            상세 보기
          </Link>
        </Button>
        {actions}
      </div>
    </article>
  );
}
