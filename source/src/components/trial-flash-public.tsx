import { useEffect, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { getMyCounselorLibraryFn, setCounselorFavoriteFn } from "@/lib/catalog.functions";
import { browseTrialFlashFn, getPublicTrialFlashFn } from "@/lib/trial-flash.functions";
import { safeCounselorPhoto } from "@/lib/community-types";
import {
  safeTrialFlashReadError,
  trialFlashPhases,
  type TrialFlashPublicSale,
} from "@/lib/trial-flash";
import { TrialFlashCountdown } from "./trial-flash-countdown";
import { CounselorSubscriptionActions } from "./counselor-subscriptions";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, SupportPager, supportPanel } from "./support-ui";

const money = (value: number) => value.toLocaleString("ko-KR") + "원";
function useRefresh(reload: () => void) {
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [reload]);
}
export function TrialFlashPublicCard({
  sale,
  serverTime,
  page = 1,
  detail = false,
}: {
  sale: TrialFlashPublicSale;
  serverTime: string;
  page?: number;
  detail?: boolean;
}) {
  const { user, loading } = useAuth(),
    photo = safeCounselorPhoto(sale.photoUrl);
  const path = `/trial-deals/${sale.id}?page=${page}`;
  const action = (anchor: string) =>
    user ? `${path}#${anchor}` : `/login?redirectTo=${encodeURIComponent(path)}`;
  return (
    <article
      className={supportPanel + " min-w-0 space-y-3"}
      data-testid="trial-sale-card"
      data-public="true"
      data-sale-id={sale.id}
    >
      <div className="flex items-start gap-3">
        {photo && (
          <img
            src={photo}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-16 w-16 shrink-0 rounded-xl object-cover"
          />
        )}
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold">
            {detail ? (
              sale.title
            ) : (
              <a className="underline-offset-4 hover:underline" href={path}>
                {sale.title}
              </a>
            )}
          </h2>
          <a className="break-words underline" href={`/counselors/${sale.counselorId}`}>
            {sale.counselorName}
          </a>
          <p className="text-sm">
            {sale.fields.includes("tarot") ? "타로 · " : ""}예약 상담 30분 · 후기 {sale.reviewCount}
            개
          </p>
        </div>
      </div>
      <p>
        <span className="text-xs">시험 가격 </span>
        <strong>{money(sale.trialPrice)}</strong>
        {sale.discountPercent !== null && sale.referencePrice !== null && (
          <>
            <span className="ml-2 font-semibold text-primary">{sale.discountPercent}% 할인</span>{" "}
            <del className="text-sm text-muted-foreground">{money(sale.referencePrice)}</del>
          </>
        )}
      </p>
      <p>
        {trialFlashPhases[sale.phase]} · 남은 수량 {sale.remaining}개
      </p>
      <p className="text-sm text-muted-foreground">
        <TrialFlashCountdown key={serverTime} sale={sale} serverTime={serverTime} />
      </p>
      {!detail && (
        <div className="flex flex-wrap gap-4 text-sm underline">
          <a href={path}>상세 보기</a>
          {!loading && (
            <>
              <a href={action("favorite")}>찜하기</a>
              <a href={action("restock")}>알림 받기</a>
            </>
          )}
        </div>
      )}
    </article>
  );
}
export function PublicTrialFlashList({ page }: { page: number }) {
  const list = useCommunityLoad(
    `public-flash:${page}`,
    true,
    () => browseTrialFlashFn({ data: { page } }),
    true,
    true,
    safeTrialFlashReadError,
  );
  useRefresh(list.reload);
  useEffect(() => {
    if (list.data && list.data.page !== page)
      window.history.replaceState(null, "", `/trial-deals?page=${list.data.page}`);
  }, [list.data, page]);
  return (
    <div className="space-y-6">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          {list.data.total === 0 && <p>게시된 특가가 없어요.</p>}
          {(["available", "sold_out", "scheduled", "ended"] as const).map((phase) => {
            const items = list.data!.items.filter((sale) => sale.phase === phase);
            if (!items.length) return null;
            return (
              <section
                key={phase}
                className="space-y-3"
                aria-label={phase === "sold_out" ? "매진 선생님" : trialFlashPhases[phase]}
              >
                <h2 className="text-xl font-semibold">
                  {phase === "sold_out" ? "매진 선생님" : trialFlashPhases[phase]}
                </h2>
                {phase === "sold_out" && (
                  <p className="text-sm">찜하거나 다음 재개 알림을 받아 보세요.</p>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  {items.map((sale) => (
                    <TrialFlashPublicCard
                      key={sale.id}
                      sale={sale}
                      serverTime={list.data!.serverTime}
                      page={list.data!.page}
                    />
                  ))}
                </div>
              </section>
            );
          })}
          <SupportPager
            page={list.data.page}
            total={list.data.total}
            size={list.data.size}
            onPage={(next) => {
              window.location.href = `/trial-deals?page=${next}`;
            }}
          />
        </>
      )}
    </div>
  );
}
function Favorite({ counselorId, owner }: { counselorId: string; owner: string }) {
  const list = useCommunityLoad(`flash-favorite:${owner}:${counselorId}`, true, async () => {
    const value = await getMyCounselorLibraryFn();
    if (value.actorId !== owner) throw new Error("계정이 변경되었습니다.");
    return value;
  });
  const mutation = useSupportMutation(owner),
    active = !!list.data?.favorites.some((item) => item.id === counselorId);
  return (
    <div className="space-y-2">
      <SupportLoadState
        loading={list.loading}
        error={list.error ? "찜 상태를 불러오지 못했어요." : null}
        reload={list.reload}
      />
      {list.data && (
        <Button
          variant="outlineGold"
          disabled={mutation.pending}
          onClick={() =>
            void mutation.run(
              `flash-favorite:${counselorId}`,
              { counselorId, favorite: !active },
              async () => {
                const result = await setCounselorFavoriteFn({
                  data: { counselorId, favorite: !active },
                });
                if (result.actorId !== owner) throw new Error("계정이 변경되었습니다.");
                return result;
              },
              () => {
                list.reload();
                announceCommunityChange();
              },
            )
          }
        >
          {active ? "찜 해제" : "찜하기"}
        </Button>
      )}
      <SupportFeedback {...mutation} />
    </div>
  );
}
export function PublicTrialFlashDetail({
  saleId,
  page,
  children,
}: {
  saleId: string;
  page: number;
  children: ReactNode;
}) {
  const { user, loading, error } = useAuth();
  const list = useCommunityLoad(
    `public-flash-detail:${saleId}`,
    true,
    () => getPublicTrialFlashFn({ data: { id: saleId } }),
    true,
    true,
    safeTrialFlashReadError,
  );
  useRefresh(list.reload);
  const path = `/trial-deals/${saleId}?page=${page}`;
  return (
    <div className="space-y-5">
      <a className="underline" href={`/trial-deals?page=${page}`}>
        특가 목록
      </a>
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          <TrialFlashPublicCard
            sale={list.data.sale}
            serverTime={list.data.serverTime}
            detail
            page={page}
          />
          {children}
          <section id="favorite" aria-label="선생님 찜" className={supportPanel}>
            <h2 className="font-semibold">선생님 찜</h2>
            {loading ? (
              <p role="status">계정 확인 중</p>
            ) : error ? (
              <SupportFeedback error={error} />
            ) : user ? (
              <Favorite key={user.id} owner={user.id} counselorId={list.data.sale.counselorId} />
            ) : (
              <a className="underline" href={`/login?redirectTo=${encodeURIComponent(path)}`}>
                로그인하고 찜하기
              </a>
            )}
          </section>
          <div id="restock">
            <CounselorSubscriptionActions
              counselorId={list.data.sale.counselorId}
              returnPath={path}
              onlyKind="flash_trial"
            />
          </div>
        </>
      )}
    </div>
  );
}
