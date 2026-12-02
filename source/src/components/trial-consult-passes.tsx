import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useAuth } from "@/lib/auth";
import {
  myTrialConsultPassesFn,
  exchangeTrialConsultPassFn,
  trialConsultPassOffersFn,
} from "@/lib/benefits.functions";
import { safeBenefitReadError, trialPassHref, trialPassSearch } from "@/lib/benefits";
import { getCounselorProfileFn } from "@/lib/catalog.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "./ui/button";
import { TrialPassBookings } from "./trial-pass-bookings";
import { AuthConnectionRetry, SupportFeedback, SupportLoadState, supportPanel } from "./support-ui";

async function readPassCatalog(notesOnly: boolean, signal: AbortSignal) {
  const offers = await trialConsultPassOffersFn({ signal });
  if (!notesOnly || !offers.length) return { items: offers, hasOffers: offers.length > 0 };
  const published = new Map<string, boolean>();
  let next = 0;
  async function checkProfiles() {
    while (next < offers.length) {
      signal.throwIfAborted();
      const { counselorId } = offers[next++];
      try {
        const profile = await getCounselorProfileFn({ data: { counselorId }, signal });
        if (profile.id === counselorId && typeof profile.noteSupport === "boolean")
          published.set(counselorId, profile.noteSupport);
      } catch {
        signal.throwIfAborted();
        // A withdrawn offer can lose its profile during this read. Check eligibility again below.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, offers.length) }, checkProfiles));
  signal.throwIfAborted();
  const current = await trialConsultPassOffersFn({ signal });
  if (current.some((item) => !published.has(item.counselorId)))
    throw Error("Incomplete public consultation note statuses");
  return {
    items: current.filter((item) => published.get(item.counselorId)),
    hasOffers: current.length > 0,
  };
}
export function TrialConsultPasses({ notesOnly = false }: { notesOnly?: boolean } = {}) {
  const { user, loading, error } = useAuth();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [notesOnly]);
  const catalog = useCommunityLoad(
    "trial-consult-pass-catalog:" + notesOnly,
    true,
    () => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      return readPassCatalog(notesOnly, controller.signal);
    },
    true,
    false,
    notesOnly
      ? () => "상담권 대상과 상담노트 지원 표시를 모두 확인하지 못했어요. 다시 불러와 주세요."
      : undefined,
  );
  const destination = trialPassHref(notesOnly);
  return (
    <>
      <section className={supportPanel} aria-label="대상 상담사">
        <h2 className="text-lg font-semibold">대상 상담사</h2>
        <nav aria-label="상담권 대상 필터" className="flex flex-wrap gap-2">
          {[false, true].map((filter) => (
            <Button
              key={String(filter)}
              variant={notesOnly === filter ? "gold" : "outline"}
              asChild
            >
              <Link
                to="/benefits"
                search={trialPassSearch(filter)}
                resetScroll={false}
                activeOptions={{ exact: true }}
                aria-current={notesOnly === filter ? "page" : undefined}
              >
                {filter ? "상담노트 지원" : "전체"}
              </Link>
            </Button>
          ))}
        </nav>
        {notesOnly && (
          <p className="text-sm text-muted-foreground">
            공개 프로필에 상담노트 지원을 표시한 상담사입니다.
          </p>
        )}
        <SupportLoadState loading={catalog.loading} error={catalog.error} reload={catalog.reload} />
        {catalog.data &&
          (catalog.data.items.length ? (
            <ul className="space-y-2">
              {catalog.data.items.map((c) => (
                <li
                  id={"pass-counselor-" + c.counselorId}
                  key={c.counselorId}
                  className="flex flex-wrap items-center gap-2"
                >
                  <Link
                    to="/counselors/$tarotistId"
                    params={{ tarotistId: c.counselorId }}
                    search={{ origin: "passes", ...(notesOnly && { noteSupport: true }) }}
                    className="underline"
                  >
                    {c.name}
                  </Link>
                  {notesOnly && (
                    <span className="rounded-full border px-2 py-1 text-xs">상담노트 지원</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {catalog.data.hasOffers
                ? "상담노트 지원을 공개한 대상 상담사가 없어요."
                : "현재 교환할 수 있는 시험 상담권이 없어요."}
            </p>
          ))}
      </section>
      {loading ? (
        <p role="status">계정을 확인하고 있어요.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <MyPasses key={user.id} actorId={user.id} destination={destination} />
      ) : (
        !!catalog.data?.hasOffers && (
          <Button asChild>
            <Link to="/login" search={{ redirectTo: destination }}>
              로그인하고 교환하기
            </Link>
          </Button>
        )
      )}
    </>
  );
}
function MyPasses({ actorId, destination }: { actorId: string; destination: string }) {
  const wallet = useCommunityLoad(
    "trial-consult-passes:" + actorId,
    true,
    () => myTrialConsultPassesFn({ data: { expectedActorId: actorId } }),
    true,
    false,
    safeBenefitReadError,
  );
  const exchange = useSupportMutation(actorId);
  return (
    <section className={supportPanel} aria-label="내 시험 상담권">
      <h2 className="text-lg font-semibold">내 시험 상담권</h2>
      <SupportLoadState {...wallet} loginReturn={destination} />
      {wallet.data &&
        (wallet.data.items.length ? (
          <ul className="space-y-3">
            {wallet.data.items.map((pass) => (
              <li key={pass.id} className="flex flex-wrap items-center justify-between gap-3">
                <span>{pass.name ?? "비공개 상담사"}</span>
                {pass.exchangedAt ? (
                  <TrialPassBookings actorId={actorId} passId={pass.id} />
                ) : (
                  <Button
                    disabled={exchange.pending}
                    onClick={() => {
                      const payload = { id: pass.id, expectedActorId: actorId };
                      void exchange.run(
                        "consult-pass-exchange",
                        payload,
                        (requestId) =>
                          exchangeTrialConsultPassFn({ data: { ...payload, requestId } }),
                        wallet.reload,
                      );
                    }}
                  >
                    상담권 교환
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>교환하거나 보유한 시험 상담권이 없어요.</p>
        ))}
      <SupportFeedback {...exchange} />
      {exchange.error && (
        <Button variant="outline" onClick={wallet.reload}>
          내 상담권 다시 확인
        </Button>
      )}
    </section>
  );
}
