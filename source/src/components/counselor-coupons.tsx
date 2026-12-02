import { useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { benefitDashboardFn, benefitExchangeFn } from "@/lib/benefits.functions";
import * as api from "@/lib/counselor-coupons.functions";
import { couponOfferSchema, quoteLabels, type CouponOffer } from "@/lib/counselor-coupons";
import { eventDate } from "@/lib/site-events";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportLoadState, SupportFeedback, supportInput, supportPanel } from "./support-ui";
import { resolveLoginRedirect } from "@/lib/login-redirect";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-8 pb-36">
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          시험 쿠폰 · 실제 결제나 예약 금액에는 적용되지 않습니다.
        </p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function OfferSummary({ offer }: { offer: CouponOffer }) {
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold break-words">{offer.title}</p>
      <p>30분 1회 · 시험 할인 {offer.discountAmount.toLocaleString()}원</p>
      <p>
        기준 {offer.referencePrice.toLocaleString()}원 → 시험가 {offer.trialPrice.toLocaleString()}
        원
      </p>
      <p>
        {offer.couponCost} P · 남은 수량 {offer.stockRemaining}개 · 1인 {offer.perUserLimit}개
      </p>
      <p className="text-muted-foreground">
        {eventDate(offer.endsAt)}까지 · 발급 후 최대 {offer.validDays}일
      </p>
    </div>
  );
}
export function CounselorCouponOffers({ counselorId }: { counselorId: string }) {
  const profilePath = `/counselors/${counselorId}`;
  const currentProfilePath = useRouterState({
    select: (state) =>
      state.location.pathname === profilePath
        ? `${state.location.pathname}${state.location.searchStr}`
        : profilePath,
  });
  const returnPath =
    resolveLoginRedirect(currentProfilePath) ?? resolveLoginRedirect(profilePath) ?? "/counselors";
  const { user, loading } = useAuth(),
    list = useServerFn(api.counselorCouponListFn);
  const result = useCommunityLoad(`coupons:public:${counselorId}`, true, () =>
    list({ data: { counselorId } }),
  );
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">쿠폰</h2>
      <SupportLoadState {...result} />
      {result.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">지금 받을 수 있는 쿠폰이 없습니다.</p>
      )}
      {result.data?.items.map((offer) => (
        <article key={offer.policyId} className={supportPanel}>
          <OfferSummary offer={offer} />
          {loading ? (
            <p role="status">로그인 상태 확인 중입니다.</p>
          ) : user ? (
            <OfferClaim
              key={`${user.id}:${offer.policyId}`}
              owner={user.id}
              offer={offer}
              onSaved={result.reload}
            />
          ) : (
            <Button asChild>
              <Link to="/login" search={{ redirectTo: returnPath }}>
                로그인하고 쿠폰 받기
              </Link>
            </Button>
          )}
        </article>
      ))}
    </section>
  );
}
function OfferClaim({
  owner,
  offer,
  onSaved,
}: {
  owner: string;
  offer: CouponOffer;
  onSaved: () => void;
}) {
  const mutation = useSupportMutation(owner),
    exchange = useServerFn(benefitExchangeFn);
  const [received, setReceived] = useState(false);
  return (
    <>
      <Button
        disabled={mutation.pending || !offer.available || offer.stockRemaining === 0}
        onClick={() =>
          void mutation.run(
            "counselor-coupon-claim",
            { policyId: offer.policyId },
            (requestId) => exchange({ data: { policyId: offer.policyId, requestId } }),
            () => {
              setReceived(true);
              onSaved();
              announceCommunityChange();
            },
          )
        }
      >
        쿠폰 받기 · {offer.couponCost} P
      </Button>
      <SupportFeedback {...mutation} />
      {received && <p role="status">내 쿠폰에 보관했습니다.</p>}
      <Link className="block underline text-sm" to="/benefits">
        내 쿠폰함
      </Link>
      <Link className="block underline text-sm" to="/coupon-quotes">
        시험 견적
      </Link>
    </>
  );
}
export function CouponQuotesPage() {
  const { user, loading } = useAuth();
  return (
    <Frame title="시험 견적">
      {loading ? (
        <p role="status">계정을 확인하고 있습니다.</p>
      ) : user ? (
        <QuoteWallet key={user.id} owner={user.id} />
      ) : (
        <Link to="/login" search={{ redirectTo: "/coupon-quotes" }} className="underline">
          로그인하고 확인
        </Link>
      )}
    </Frame>
  );
}
function QuoteWallet({ owner }: { owner: string }) {
  const dashboard = useServerFn(api.couponQuoteDashboardFn),
    wallet = useServerFn(benefitDashboardFn),
    create = useServerFn(api.couponQuoteCreateFn),
    action = useServerFn(api.couponQuoteActionFn);
  const result = useCommunityLoad(`coupon-quotes:${owner}`, true, async () => {
    const [quotes, coupons] = await Promise.all([dashboard(), wallet({ data: { page: 1 } })]);
    return { ...quotes, coupons: coupons.coupons ?? [] };
  });
  const mutation = useSupportMutation(owner),
    [chosen, setChosen] = useState("");
  const candidates =
    result.data?.coupons.filter((c) => c.targeted && c.status === "available" && !c.giftPending) ??
    [];
  const selected = candidates.find((c) => c.id === chosen),
    target = result.data?.offers.find((o) => o.policyId === selected?.policyId);
  return (
    <>
      <Link to="/benefits" className="underline">
        내 쿠폰함
      </Link>
      <SupportLoadState {...result} />
      <SupportFeedback {...mutation} />
      {result.data && (
        <>
          <section className={supportPanel}>
            <h2 className="font-semibold">쿠폰 선택</h2>
            {candidates.length ? (
              <>
                <label className="block">
                  보유 쿠폰
                  <select
                    className={supportInput}
                    value={chosen}
                    onChange={(e) => setChosen(e.target.value)}
                  >
                    <option value="">선택해 주세요</option>
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} · {c.id.slice(-6)}
                      </option>
                    ))}
                  </select>
                </label>
                {target && (
                  <>
                    <p>{target.counselorName} · 예약 상담 30분 1회</p>
                    <p className="text-sm">
                      쿠폰 1개만 적용됩니다. 견적 유효기간은 최대 5분입니다.
                    </p>
                    <Button
                      disabled={mutation.pending || !target.available}
                      onClick={() => {
                        const payload = {
                          couponId: selected!.id,
                          counselorId: target.counselorId,
                          productCode: "booking_30" as const,
                          quantity: 1 as const,
                        };
                        void mutation.run(
                          "coupon-quote-create",
                          payload,
                          (requestId) => create({ data: { ...payload, requestId } }),
                          () => result.reload(),
                        );
                      }}
                    >
                      견적 확인
                    </Button>
                    {!target.available && (
                      <p className="text-sm">상담사나 쿠폰 조건이 변경되었습니다.</p>
                    )}
                  </>
                )}
              </>
            ) : (
              <p>견적에 사용할 쿠폰이 없습니다.</p>
            )}
          </section>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">내 견적</h2>
            {result.data.quotes.length === 0 && <p>아직 만든 견적이 없습니다.</p>}
            {result.data.quotes.map((quote) => (
              <article
                key={quote.id}
                data-testid={`coupon-quote-${quote.id}`}
                className={supportPanel}
              >
                <p className="font-semibold">
                  {result.data!.offers.find((o) => o.policyId === quote.policyId)?.counselorName ??
                    "상담사"}{" "}
                  · {quoteLabels[quote.status]}
                </p>
                <p>
                  기준 {quote.baseAmount.toLocaleString()}원 − 시험 할인{" "}
                  {quote.discountAmount.toLocaleString()}원 ={" "}
                  <strong>{quote.finalAmount.toLocaleString()}원</strong>
                </p>
                <p className="text-sm">30분 1회 · {eventDate(quote.expiresAt)}까지</p>
                <div className="flex flex-wrap gap-3">
                  {(quote.status === "quoted"
                    ? ["accept", "cancel"]
                    : quote.status === "accepted"
                      ? ["cancel"]
                      : []
                  ).map((kind) => (
                    <Button
                      key={kind}
                      variant={kind === "accept" ? "default" : "outline"}
                      disabled={mutation.pending}
                      onClick={() => {
                        const payload = {
                          id: quote.id,
                          action: kind as "accept" | "cancel",
                          expectedRevision: quote.revision,
                        };
                        void mutation.run(
                          "coupon-quote-action",
                          payload,
                          (requestId) => action({ data: { ...payload, requestId } }),
                          () => {
                            result.reload();
                            announceCommunityChange();
                          },
                        );
                      }}
                    >
                      {kind === "accept"
                        ? "시험 적용"
                        : quote.status === "accepted"
                          ? "적용 취소"
                          : "견적 취소"}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  쿠폰의 시험 사용 상태만 변경됩니다. 결제 완료나 예약 확정이 아닙니다.
                </p>
              </article>
            ))}
          </section>
          <Button variant="outline" onClick={result.reload}>
            새로 불러오기
          </Button>
        </>
      )}
    </>
  );
}
export function AdminCounselorCouponsPage() {
  const access = useAdminAccess();
  return (
    <Frame title="상담사 쿠폰 관리">
      {access.loading ? (
        <p role="status">권한 확인 중입니다.</p>
      ) : access.isAdmin && access.userId ? (
        <CouponAdmin key={access.userId} owner={access.userId} />
      ) : (
        <p role="alert">관리자만 처리할 수 있습니다.</p>
      )}
    </Frame>
  );
}
function CouponAdmin({ owner }: { owner: string }) {
  const read = useServerFn(api.counselorCouponAdminFn),
    create = useServerFn(api.counselorCouponCreateFn);
  const data = useCommunityLoad(`coupon-offer-admin:${owner}`, true, () => read()),
    mutation = useSupportMutation(owner);
  const [values, setValues] = useState({
    counselorId: "",
    title: "",
    couponCost: "",
    totalStock: "",
    perUserLimit: "",
    validDays: "",
    discountAmount: "",
    startsAt: "",
    endsAt: "",
    reason: "",
  });
  const set = (key: keyof typeof values, value: string) =>
    setValues((v) => ({ ...v, [key]: value }));
  const input = {
    counselorId: values.counselorId,
    policy: {
      title: values.title,
      attendancePoints: 1,
      couponCost: Number(values.couponCost),
      totalStock: Number(values.totalStock),
      perUserLimit: Number(values.perUserLimit),
      validDays: Number(values.validDays),
    },
    discountAmount: Number(values.discountAmount),
    startsAt: Number.isFinite(Date.parse(values.startsAt))
      ? new Date(values.startsAt).toISOString()
      : "",
    endsAt: Number.isFinite(Date.parse(values.endsAt)) ? new Date(values.endsAt).toISOString() : "",
    reason: values.reason,
  };
  const valid = couponOfferSchema.safeParse({
    ...input,
    requestId: "00000000-0000-4000-8000-000000000000",
  }).success;
  return (
    <>
      <SupportLoadState {...data} />
      <SupportFeedback {...mutation} />
      {data.data && (
        <>
          <form
            className={supportPanel}
            onSubmit={(e) => {
              e.preventDefault();
              if (valid)
                void mutation.run(
                  "coupon-offer-create",
                  input,
                  (requestId) => create({ data: { ...input, requestId } }),
                  () => data.reload(),
                );
            }}
          >
            <h2 className="font-semibold">새 쿠폰</h2>
            <fieldset disabled={mutation.pending || !data.data.available} className="space-y-3">
              <label className="block">
                상담사
                <select
                  className={supportInput}
                  value={values.counselorId}
                  onChange={(e) => set("counselorId", e.target.value)}
                >
                  <option value="">선택해 주세요</option>
                  {data.data.counselors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · 기준 {c.price.toLocaleString()}원
                    </option>
                  ))}
                </select>
              </label>
              {(
                [
                  ["title", "쿠폰 이름", "text"],
                  ["couponCost", "교환 포인트", "number"],
                  ["totalStock", "총 수량", "number"],
                  ["perUserLimit", "1인 한도", "number"],
                  ["validDays", "발급 후 유효일", "number"],
                  ["discountAmount", "시험 할인액", "number"],
                  ["startsAt", "시작 시각", "datetime-local"],
                  ["endsAt", "종료 시각", "datetime-local"],
                  ["reason", "변경 사유", "text"],
                ] as const
              ).map(([key, label, type]) => (
                <label className="block" key={key}>
                  {label}
                  <input
                    className={supportInput}
                    type={type}
                    min={type === "number" ? 1 : undefined}
                    value={values[key]}
                    onChange={(e) => set(key, e.target.value)}
                    required
                  />
                </label>
              ))}
              <p className="text-xs text-muted-foreground">
                기간은 이 기기 시간대 기준입니다. 발급한 쿠폰 조건은 보존되며 새 조건은 새 쿠폰으로
                등록합니다.
              </p>
              <Button disabled={!valid || mutation.pending || !data.data.available}>
                초안 저장
              </Button>
            </fieldset>
          </form>
          {!data.data.available && <p>지금은 시험 혜택을 이용할 수 없습니다.</p>}
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">쿠폰 목록</h2>
            {data.data.items.length === 0 && <p>등록한 쿠폰이 없습니다.</p>}
            {data.data.items.map((offer) => (
              <OfferPublication
                key={`${offer.policyId}:${offer.revision}`}
                owner={owner}
                offer={offer}
                reload={data.reload}
              />
            ))}
            <details>
              <summary>변경 기록</summary>
              <ol className="space-y-2 py-3">
                {data.data.history.map((item, index) => (
                  <li key={`${item.policyId}:${index}`} className="break-words text-sm">
                    {{ created: "등록", published: "게시", unpublished: "게시 중단" }[item.action]}{" "}
                    · {eventDate(item.createdAt)} · {item.reason}
                  </li>
                ))}
              </ol>
            </details>
          </section>
        </>
      )}
    </>
  );
}
function OfferPublication({
  owner,
  offer,
  reload,
}: {
  owner: string;
  offer: CouponOffer;
  reload: () => void;
}) {
  const [reason, setReason] = useState(""),
    mutation = useSupportMutation(owner),
    publish = useServerFn(api.counselorCouponPublishFn);
  return (
    <article className={supportPanel}>
      <h3 className="font-semibold">
        {offer.counselorName} · {offer.published ? "게시 중" : "미게시"}
      </h3>
      <OfferSummary offer={offer} />
      <label className="block">
        게시 변경 사유
        <input
          className={supportInput}
          maxLength={240}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <Button
        disabled={mutation.pending || !reason.trim()}
        onClick={() => {
          const payload = {
            policyId: offer.policyId,
            publish: !offer.published,
            expectedRevision: offer.revision,
            reason,
          };
          void mutation.run(
            "coupon-offer-publish",
            payload,
            (requestId) => publish({ data: { ...payload, requestId } }),
            () => {
              reload();
              announceCommunityChange();
            },
          );
        }}
      >
        {offer.published ? "게시 중단" : "게시"}
      </Button>
      <SupportFeedback {...mutation} />
    </article>
  );
}
