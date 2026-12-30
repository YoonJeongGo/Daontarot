import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/benefits.functions";
import {
  benefitCouponLabel,
  benefitEventLabel,
  benefitPointHref,
  benefitPolicySchema,
  safeBenefitReadError,
  type BenefitCoupon,
  type BenefitEvent,
  type BenefitPolicyInput,
} from "@/lib/benefits";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { TrialConsultPasses } from "./trial-consult-passes";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

function Frame({
  admin = false,
  couponView = false,
  points = false,
  passes = false,
  children,
}: {
  admin?: boolean;
  couponView?: boolean;
  points?: boolean;
  passes?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-36">
        <Link
          to={admin ? "/admin" : "/mypage"}
          className="inline-flex min-h-11 items-center underline"
        >
          {admin ? "예약 관리로" : "내 예약 · 마이로"}
        </Link>
        <h1 className="text-2xl font-bold">
          {admin
            ? "혜택 관리"
            : passes
              ? "상담권"
              : points
                ? "포인트 내역"
                : couponView
                  ? "쿠폰함"
                  : "내 혜택"}
        </h1>
        <p className="rounded-lg border border-gold/40 p-3 text-sm">
          시험 혜택 · 실제 결제나 현금 교환에는 사용할 수 없어요.
        </p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function History({ events, admin = false }: { events: BenefitEvent[]; admin?: boolean }) {
  return (
    <section className={supportPanel}>
      <h2 className="text-lg font-semibold">이용 내역</h2>
      {events.length === 0 ? (
        <p>아직 내역이 없어요.</p>
      ) : (
        <ul className="space-y-3">
          {events.map((e) => (
            <li
              key={e.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b pb-3"
            >
              <div>
                <p>
                  {benefitEventLabel[e.kind]}
                  {e.policyVersion !== null && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      정책 v{e.policyVersion}
                    </span>
                  )}
                </p>
                <time className="text-xs text-muted-foreground" dateTime={e.createdAt}>
                  {new Date(e.createdAt).toLocaleString("ko-KR")}
                </time>
                {admin && (
                  <dl className="mt-2 break-all text-xs text-muted-foreground">
                    {e.ownerId && (
                      <>
                        <dt>대상 회원</dt>
                        <dd>{e.ownerId}</dd>
                      </>
                    )}
                    {e.couponId && (
                      <>
                        <dt>쿠폰</dt>
                        <dd>{e.couponId}</dd>
                      </>
                    )}
                    {e.actorId && (
                      <>
                        <dt>처리자</dt>
                        <dd>{e.actorId}</dd>
                      </>
                    )}
                  </dl>
                )}
              </div>
              <div className="text-right">
                <p>
                  {e.points > 0 ? "+" : ""}
                  {e.points} P
                </p>
                {e.balanceAfter !== null && (
                  <p className="text-xs">잔액 {e.balanceAfter.toLocaleString("ko-KR")} P</p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
export function BenefitsPage({
  couponView = false,
  passes = false,
  passNotesOnly = false,
  pointPage,
}: {
  couponView?: boolean;
  passes?: boolean;
  passNotesOnly?: boolean;
  pointPage?: number;
}) {
  const { user, loading, error } = useAuth();
  const navigate = useNavigate(),
    redirected = useRef<string | null>(null);
  const destination =
    pointPage !== undefined
      ? benefitPointHref(pointPage)
      : couponView
        ? "/benefits?view=coupons"
        : null;
  useEffect(() => {
    if (!destination || loading || error || user) {
      redirected.current = null;
      return;
    }
    if (redirected.current === destination) return;
    redirected.current = destination;
    void navigate({
      to: "/login",
      search: { redirectTo: destination },
      replace: true,
    });
  }, [destination, loading, error, user, navigate]);
  if (passes)
    return (
      <Frame passes>
        <TrialConsultPasses notesOnly={passNotesOnly} />
      </Frame>
    );
  return (
    <Frame couponView={couponView} points={pointPage !== undefined}>
      {loading ? (
        <p role="status">불러오는 중입니다.</p>
      ) : error ? (
        <p role="alert">계정을 확인하지 못했습니다. 새로고침해 주세요.</p>
      ) : !user ? (
        destination ? (
          <p role="status">로그인 화면으로 이동 중</p>
        ) : (
          <Link
            to="/login"
            search={{ redirectTo: "/benefits" }}
            className="inline-flex min-h-11 items-center underline"
          >
            로그인 후 확인
          </Link>
        )
      ) : pointPage !== undefined ? (
        <PointHistory key={user.id} owner={user.id} page={pointPage} />
      ) : (
        <BenefitWallet key={user.id} owner={user.id} couponView={couponView} />
      )}
    </Frame>
  );
}
function PointHistory({ owner, page }: { owner: string; page: number }) {
  const navigate = useNavigate();
  const read = useForumLoad(
    `${owner}:point-history:${page}`,
    true,
    () => api.benefitPointHistoryFn({ data: { page, expectedActorId: owner } }),
    true,
    safeBenefitReadError,
  );
  const data = read.data;
  const onPage = (next: number) =>
    void navigate({
      to: "/benefits",
      search: { view: "points", page: next > 1 ? next : undefined },
    });
  return (
    <>
      <SupportLoadState {...read} loginReturn={benefitPointHref(page)} />
      {data && !data.available && <p>지금은 혜택을 이용할 수 없어요.</p>}
      {data?.available && (
        <>
          <section className={supportPanel}>
            <h2 className="text-lg font-semibold">시험 포인트 잔액</h2>
            <p className="text-3xl font-bold">{data.balance.toLocaleString("ko-KR")} P</p>
            <div className="flex flex-wrap items-center gap-4">
              <Button variant="outline" disabled={read.loading} onClick={read.reload}>
                새로고침
              </Button>
              <Link to="/benefits" search={{}} className="underline">
                출석·혜택
              </Link>
            </div>
          </section>
          {page > 1 && !data.events.length ? (
            <section className={supportPanel}>
              <p>이 페이지에 포인트 내역이 없어요.</p>
              <Button variant="outline" onClick={() => onPage(1)}>
                첫 페이지로
              </Button>
            </section>
          ) : (
            <>
              <History events={data.events} />
              <SupportPager page={data.page} total={data.total} size={data.size} onPage={onPage} />
            </>
          )}
        </>
      )}
    </>
  );
}
function BenefitWallet({ owner, couponView }: { owner: string; couponView: boolean }) {
  const [page, setPage] = useState(1);
  const load = useForumLoad(
    `${owner}:benefits:${page}`,
    true,
    () => api.benefitDashboardFn({ data: { page } }),
    true,
    safeBenefitReadError,
  );
  const mutation = useSupportMutation(owner);
  const refresh = () => load.reload();
  const data = load.data;
  const couponHeading = useRef<HTMLHeadingElement>(null),
    focusedCoupons = useRef(false);
  useEffect(() => {
    if (!couponView) {
      focusedCoupons.current = false;
      return;
    }
    if (data?.available && couponHeading.current && !focusedCoupons.current) {
      focusedCoupons.current = true;
      couponHeading.current.focus({ preventScroll: true });
      couponHeading.current.scrollIntoView?.({ block: "start" });
    }
  }, [couponView, data?.available]);
  const policy = data?.policy;
  const action = (coupon: BenefitCoupon, action: "use" | "undo_use" | "return") => {
    const payload = { id: coupon.id, action, expectedRevision: coupon.revision };
    void mutation.run(
      `benefit-${coupon.id}`,
      payload,
      (requestId) => api.benefitCouponActionFn({ data: { ...payload, requestId } }),
      refresh,
    );
  };
  return (
    <>
      <SupportLoadState
        {...load}
        loginReturn={couponView ? "/benefits?view=coupons" : "/benefits"}
      />
      <SupportFeedback {...mutation} />
      {data && !data.available && <p>지금은 혜택을 이용할 수 없어요.</p>}
      {data?.available && (
        <>
          {!couponView && (
            <section className={supportPanel}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">시험 포인트</h2>
                  <p className="text-3xl font-bold">
                    {(data.balance ?? 0).toLocaleString("ko-KR")} P
                  </p>
                  <Link to="/benefits" search={{ view: "points" }} className="underline">
                    포인트 내역
                  </Link>
                </div>
                <Button variant="outline" onClick={refresh} disabled={load.loading}>
                  새로고침
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">출석 기준: 한국 시간 · {data.day}</p>
              {policy ? (
                <>
                  <p>오늘 출석하면 {policy.attendancePoints} P</p>
                  <Button
                    variant="gold"
                    disabled={mutation.pending || data.attendedToday}
                    onClick={() =>
                      void mutation.run(
                        "benefit-attend",
                        { day: data.day },
                        (requestId) => api.benefitAttendFn({ data: { requestId } }),
                        refresh,
                      )
                    }
                  >
                    {data.attendedToday ? "오늘 출석 완료" : "출석하기"}
                  </Button>
                </>
              ) : (
                <p>새로운 적립과 교환이 잠시 중지됐어요.</p>
              )}
            </section>
          )}
          {policy && !couponView && (
            <section className={supportPanel}>
              <h2 className="text-lg font-semibold">포인트로 쿠폰 받기</h2>
              <p className="break-words">
                {policy.title} · 정책 v{policy.version}
              </p>
              <p>
                {policy.couponCost} P · 발급 후 {policy.validDays}일
              </p>
              <p className="text-sm text-muted-foreground">
                남은 수량 {data.stockRemaining}개 · 내 발급 {data.myPolicyIssued}/
                {policy.perUserLimit}개
              </p>
              <p className="text-xs text-muted-foreground">
                교환 취소 시 포인트가 복원돼요. 발급 횟수는 복원되지 않아요.
              </p>
              <Button
                variant="gold"
                disabled={
                  mutation.pending ||
                  (data.balance ?? 0) < policy.couponCost ||
                  !data.stockRemaining ||
                  (data.myPolicyIssued ?? 0) >= policy.perUserLimit
                }
                onClick={() =>
                  void mutation.run(
                    "benefit-exchange",
                    { policyId: policy.id },
                    (requestId) =>
                      api.benefitExchangeFn({ data: { policyId: policy.id, requestId } }),
                    refresh,
                  )
                }
              >
                쿠폰 교환
              </Button>
            </section>
          )}
          <section className={supportPanel}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 ref={couponHeading} tabIndex={-1} className="scroll-mt-24 text-lg font-semibold">
                내 쿠폰
              </h2>
              {couponView && (
                <Button variant="outline" onClick={refresh} disabled={load.loading}>
                  새로고침
                </Button>
              )}
            </div>
            {couponView && (
              <Link to="/benefits" search={{}} className="block text-sm underline">
                전체 혜택
              </Link>
            )}
            {couponView && !policy && <p>새로운 적립과 교환이 잠시 중지됐어요.</p>}
            {!data.coupons?.length ? (
              <p>보유한 쿠폰이 없어요.</p>
            ) : (
              <ul className="space-y-4">
                {data.coupons.map((c) => (
                  <li
                    key={c.id}
                    data-testid={`benefit-coupon-${c.id}`}
                    className="space-y-2 rounded-lg border p-4"
                  >
                    <h3 className="break-words font-semibold">{c.title}</h3>
                    <p className="text-sm">
                      {benefitCouponLabel[c.status]} · 정책 v{c.policyVersion} · {c.cost} P
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(c.expiresAt).toLocaleString("ko-KR")}까지
                    </p>
                    {c.giftPending && (
                      <p className="text-sm">
                        선물 수령 대기 ·{" "}
                        <Link to="/gifts" className="underline">
                          선물함
                        </Link>
                      </p>
                    )}
                    {c.giftReceived && (
                      <p className="text-sm">받은 선물 · 포인트 반환과 재선물은 할 수 없어요.</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {c.targeted && (
                        <Button variant="outline" asChild>
                          <Link to="/coupon-quotes">시험 견적</Link>
                        </Button>
                      )}
                      {c.status === "available" && !c.giftPending && !c.targeted && (
                        <Button disabled={mutation.pending} onClick={() => action(c, "use")}>
                          시험 사용
                        </Button>
                      )}
                      {c.status === "used" && !c.targeted && (
                        <Button
                          variant="outline"
                          disabled={mutation.pending}
                          onClick={() => action(c, "undo_use")}
                        >
                          사용 취소
                        </Button>
                      )}
                      {(c.status === "available" || c.status === "expired") &&
                        !c.giftPending &&
                        c.canReturn !== false && (
                          <Button
                            variant="outline"
                            disabled={mutation.pending}
                            onClick={() => action(c, "return")}
                          >
                            교환 취소 · {c.cost} P 복원
                          </Button>
                        )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <History events={data.events ?? []} />
          <SupportPager page={page} total={data.total ?? 0} size={20} onPage={setPage} />
        </>
      )}
    </>
  );
}

export function BenefitAdminPage() {
  const access = useAdminAccess();
  return (
    <Frame admin>
      {access.loading ? (
        <p role="status">권한을 확인하는 중입니다.</p>
      ) : access.isAdmin && access.userId ? (
        <BenefitAdministration key={access.userId} owner={access.userId} />
      ) : (
        <p role="alert">접근 권한이 없어요.</p>
      )}
    </Frame>
  );
}
const fields = [
  ["attendancePoints", "출석 포인트", 1000],
  ["couponCost", "쿠폰 교환 포인트", 100000],
  ["totalStock", "총 발급 한도", 10000],
  ["perUserLimit", "1인 발급 한도", 20],
  ["validDays", "유효기간(일)", 365],
] as const;
function BenefitAdministration({ owner }: { owner: string }) {
  const [page, setPage] = useState(1);
  const [values, setValues] = useState({
    title: "",
    attendancePoints: "",
    couponCost: "",
    totalStock: "",
    perUserLimit: "",
    validDays: "",
  });
  const [inputError, setInputError] = useState<string | null>(null);
  const load = useForumLoad(`${owner}:benefit-admin:${page}`, true, () =>
    api.benefitAdminDashboardFn({ data: { page } }),
  );
  const mutation = useSupportMutation(owner);
  const data = load.data;
  const select = (policyId: string | null) =>
    void mutation.run(
      "benefit-policy-select",
      { policyId, expectedRevision: data?.revision },
      (requestId) =>
        api.benefitSelectPolicyFn({
          data: { policyId, expectedRevision: data!.revision, requestId },
        }),
      () => load.reload(),
    );
  return (
    <>
      <SupportLoadState {...load} />
      <SupportFeedback {...mutation} />
      {inputError && <p role="alert">{inputError}</p>}
      {data && (
        <>
          <p className="text-sm">참여 가능 계정 {data.participants}개</p>
          {!data.available ? (
            <p>현재 환경에서는 시험 혜택을 변경할 수 없어요.</p>
          ) : (
            <>
              <form
                className={supportPanel}
                onSubmit={(e) => {
                  e.preventDefault();
                  const candidate = {
                    title: values.title,
                    ...Object.fromEntries(fields.map(([key]) => [key, Number(values[key])])),
                  };
                  const parsed = benefitPolicySchema.safeParse(candidate);
                  if (!parsed.success) {
                    setInputError("이름과 각 항목의 범위를 확인해 주세요.");
                    return;
                  }
                  setInputError(null);
                  const policy: BenefitPolicyInput = parsed.data;
                  void mutation.run(
                    "benefit-policy-create",
                    policy,
                    (requestId) => api.benefitCreatePolicyFn({ data: { policy, requestId } }),
                    () => load.reload(),
                  );
                }}
              >
                <h2 className="text-lg font-semibold">새 시험 정책</h2>
                <p className="text-sm text-muted-foreground">
                  저장한 정책은 수정되지 않아요. 새 버전을 등록한 뒤 시작해 주세요.
                </p>
                <label className="block space-y-1">
                  <span>혜택 이름</span>
                  <input
                    required
                    maxLength={80}
                    className={supportInput}
                    value={values.title}
                    onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
                  />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  {fields.map(([key, label, max]) => (
                    <label className="block space-y-1" key={key}>
                      <span>{label}</span>
                      <input
                        required
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={max}
                        step={1}
                        className={supportInput}
                        value={values[key]}
                        onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                      />
                    </label>
                  ))}
                </div>
                <Button variant="gold" type="submit" disabled={mutation.pending}>
                  정책 저장
                </Button>
              </form>
              <section className={supportPanel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold">정책 버전</h2>
                  <Button
                    variant="outline"
                    disabled={mutation.pending || !data.activePolicyId}
                    onClick={() => select(null)}
                  >
                    신규 발급 중지
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  한도는 시험 정책별 누적 발급 수예요. 교환 취소 후에도 발급 수량은 복원되지 않아요.
                </p>
                {!data.policies.length && <p>등록한 정책이 없어요.</p>}
                <ul className="space-y-4">
                  {data.policies.map((p) => (
                    <li key={p.id} className="space-y-2 rounded-lg border p-4">
                      <h3 className="break-words font-semibold">
                        v{p.version} · {p.title}
                      </h3>
                      <p className="text-sm">
                        출석 {p.attendancePoints} P · 교환 {p.couponCost} P · {p.validDays}일
                      </p>
                      <p className="text-sm">
                        발급 {p.issued}/{p.totalStock} · 1인 {p.perUserLimit}개
                      </p>
                      <Button
                        disabled={mutation.pending || data.activePolicyId === p.id}
                        onClick={() => select(p.id)}
                      >
                        {data.activePolicyId === p.id ? "사용 중" : "이 정책 시작"}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
          <History events={data.events} admin />
          <SupportPager page={page} total={data.total} size={20} onPage={setPage} />
        </>
      )}
    </>
  );
}
