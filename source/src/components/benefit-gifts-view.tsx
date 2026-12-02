import { useState, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/benefit-gifts.functions";
import {
  giftActionLabel,
  giftStateLabel,
  giftReadNotice,
  parseGiftSearch,
  giftReturn,
  type GiftItem,
  type GiftSearch,
} from "@/lib/benefit-gifts";
import { benefitCouponLabel } from "@/lib/benefits";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

function Frame({ admin = false, children }: { admin?: boolean; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-36">
        <Link className="underline" to={admin ? "/admin" : "/mypage"}>
          뒤로
        </Link>
        <h1 className="text-2xl font-bold">{admin ? "선물 관리" : "선물함"}</h1>
        <p className="rounded-lg border border-gold/40 p-3 text-sm">
          시험 선물 · 실제 결제나 현금 교환에는 사용할 수 없어요.
        </p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export function GiftsPage() {
  const { user, loading, error } = useAuth();
  const search = parseGiftSearch(useSearch({ from: "/gifts" }));
  return (
    <Frame>
      {loading ? (
        <p role="status">불러오는 중입니다.</p>
      ) : error ? (
        <p role="alert">계정을 확인하지 못했어요. 새로고침해 주세요.</p>
      ) : !user ? (
        <Link className="underline" to="/login" search={{ redirectTo: giftReturn(search) }}>
          로그인 후 확인
        </Link>
      ) : (
        <GiftBox key={user.id} owner={user.id} search={search} />
      )}
    </Frame>
  );
}
function GiftBox({ owner, search }: { owner: string; search: GiftSearch }) {
  const scope = search.scope ?? "received",
    page = search.page ?? 1;
  const navigate = useNavigate({ from: "/gifts" });
  const go = (scope: "received" | "sent", page: number) =>
    void navigate({ to: "/gifts", search: parseGiftSearch({ scope, page }) });
  const [couponId, setCouponId] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const load = useForumLoad(
    `${owner}:gifts:${scope}:${page}`,
    true,
    () => api.giftDashboardFn({ data: { scope, page, expectedActorId: owner } }),
    true,
    giftReadNotice,
  );
  const mutation = useSupportMutation(owner),
    data = load.data;
  const respond = (gift: GiftItem, action: "accept" | "decline" | "cancel") => {
    const payload = { id: gift.id, action, expectedRevision: gift.revision };
    void mutation.run(
      `gift-${gift.id}`,
      payload,
      (requestId) => api.giftRespondFn({ data: { ...payload, requestId, expectedActorId: owner } }),
      () => load.reload(),
    );
  };
  return (
    <>
      <nav aria-label="선물 메뉴" className="flex flex-wrap gap-2">
        <Button
          variant={scope === "received" ? "gold" : "outline"}
          aria-pressed={scope === "received"}
          onClick={() => go("received", 1)}
        >
          받은 선물
        </Button>
        <Button
          variant={scope === "sent" ? "gold" : "outline"}
          aria-pressed={scope === "sent"}
          onClick={() => go("sent", 1)}
        >
          보낸 선물
        </Button>
        <Button variant="outline" asChild>
          <Link to="/benefits">내 혜택</Link>
        </Button>
      </nav>
      <SupportLoadState {...load} loginReturn={giftReturn(search)} reauthenticate />
      <SupportFeedback {...mutation} />
      {inputError && <p role="alert">{inputError}</p>}
      {data && (
        <>
          <form
            className={supportPanel}
            onSubmit={(e) => {
              e.preventDefault();
              const coupon = data.sendableCoupons.find((c) => c.id === couponId);
              if (!coupon || !data.recipients.some((r) => r.id === recipientId)) {
                setInputError("쿠폰과 받을 회원을 선택해 주세요.");
                return;
              }
              setInputError(null);
              const payload = { couponId, recipientId, expectedRevision: coupon.revision };
              void mutation.run(
                "gift-send",
                payload,
                (requestId) =>
                  api.giftSendFn({ data: { ...payload, requestId, expectedActorId: owner } }),
                () => {
                  setCouponId("");
                  setRecipientId("");
                  if (scope === "sent" && page === 1) load.reload();
                  else go("sent", 1);
                },
              );
            }}
          >
            <h2 className="text-lg font-semibold">선물 보내기</h2>
            <p className="text-sm text-muted-foreground">
              받기 전에는 보내기를 취소할 수 있어요. 받은 선물은 다시 보내거나 포인트로 되돌릴 수
              없어요.
            </p>
            <label className="block space-y-1">
              <span>보낼 쿠폰</span>
              <select
                className={supportInput}
                value={couponId}
                onChange={(e) => setCouponId(e.target.value)}
                disabled={mutation.pending}
              >
                <option value="">쿠폰 선택</option>
                {data.sendableCoupons.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.title} · 정책 v{c.policyVersion}
                  </option>
                ))}
              </select>
            </label>
            {!data.sendableCoupons.length && <p className="text-sm">보낼 수 있는 쿠폰이 없어요.</p>}
            <label className="block space-y-1">
              <span>받을 회원</span>
              <select
                className={supportInput}
                value={recipientId}
                onChange={(e) => setRecipientId(e.target.value)}
                disabled={mutation.pending}
              >
                <option value="">회원 선택</option>
                {data.recipients.map((r) => (
                  <option value={r.id} key={r.id}>
                    {r.alias}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="gold"
              type="submit"
              disabled={mutation.pending || !data.sendableCoupons.length || !data.recipients.length}
            >
              선물 보내기
            </Button>
          </form>
          <section className={supportPanel}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">
                {scope === "received" ? "받은 선물" : "보낸 선물"}
              </h2>
              <Button variant="outline" onClick={() => load.reload()} disabled={load.loading}>
                새로고침
              </Button>
            </div>
            {!data.items.length ? (
              page > 1 ? (
                <div className="space-y-3">
                  <p>이 페이지에는 선물이 없어요.</p>
                  <Button variant="outline" onClick={() => go(scope, 1)}>
                    첫 페이지로
                  </Button>
                </div>
              ) : (
                <p>아직 선물이 없어요.</p>
              )
            ) : (
              <ul className="space-y-4">
                {data.items.map((g) => (
                  <li
                    key={g.id}
                    data-testid={`benefit-gift-${g.id}`}
                    className="space-y-3 rounded-lg border p-4"
                  >
                    <h3 className="break-words font-semibold">{g.title}</h3>
                    <p className="text-sm">
                      {g.senderAlias} → {g.recipientAlias}
                    </p>
                    <p>
                      {giftStateLabel[g.status]} · {benefitCouponLabel[g.couponStatus]}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      정책 v{g.policyVersion} · {new Date(g.expiresAt).toLocaleString("ko-KR")}까지
                    </p>
                    {g.status === "pending" && (
                      <div className="flex flex-wrap gap-2">
                        {g.direction === "sent" ? (
                          <Button
                            variant="outline"
                            disabled={mutation.pending}
                            onClick={() => respond(g, "cancel")}
                          >
                            보내기 취소
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="gold"
                              disabled={mutation.pending || g.couponStatus === "expired"}
                              onClick={() => respond(g, "accept")}
                            >
                              선물 받기
                            </Button>
                            <Button
                              variant="outline"
                              disabled={mutation.pending}
                              onClick={() => respond(g, "decline")}
                            >
                              수령 거절
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                    {g.status === "accepted" && g.direction === "received" && (
                      <Button variant="outline" asChild>
                        <Link to="/benefits" search={{ view: "coupons" }}>
                          내 쿠폰함 보기
                        </Link>
                      </Button>
                    )}
                    <details>
                      <summary className="cursor-pointer text-sm">선물 이력</summary>
                      <ol className="mt-2 space-y-2 text-sm">
                        {g.events.map((e) => (
                          <li key={e.id}>
                            {giftActionLabel[e.action]} ·{" "}
                            <time dateTime={e.createdAt}>
                              {new Date(e.createdAt).toLocaleString("ko-KR")}
                            </time>
                          </li>
                        ))}
                      </ol>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {(data.items.length > 0 || page === 1) && (
            <SupportPager
              page={data.page}
              total={data.total}
              size={data.size}
              onPage={(p) => go(scope, p)}
            />
          )}
        </>
      )}
    </>
  );
}
export function GiftAdminPage() {
  const access = useAdminAccess();
  return (
    <Frame admin>
      {access.loading ? (
        <p role="status">권한을 확인하는 중입니다.</p>
      ) : access.isAdmin && access.userId ? (
        <GiftAudit key={access.userId} owner={access.userId} />
      ) : (
        <p role="alert">접근 권한이 없어요.</p>
      )}
    </Frame>
  );
}
function GiftAudit({ owner }: { owner: string }) {
  const [page, setPage] = useState(1);
  const load = useForumLoad(`${owner}:gift-audit:${page}`, true, () =>
    api.giftAdminDashboardFn({ data: { page } }),
  );
  return (
    <>
      <SupportLoadState {...load} />
      {load.data && (
        <>
          <section className={supportPanel}>
            <h2 className="text-lg font-semibold">처리 이력</h2>
            {!load.data.items.length ? (
              <p>처리 이력이 없어요.</p>
            ) : (
              <ul className="space-y-4">
                {load.data.items.map((e) => (
                  <li key={e.id} className="space-y-2 rounded-lg border p-4">
                    <h3 className="break-words font-semibold">
                      {e.title} · 정책 v{e.policyVersion}
                    </h3>
                    <p>
                      {giftActionLabel[e.action]} · {giftStateLabel[e.status]}
                    </p>
                    <time className="text-xs" dateTime={e.createdAt}>
                      {new Date(e.createdAt).toLocaleString("ko-KR")}
                    </time>
                    <dl className="break-all text-xs text-muted-foreground">
                      <dt>선물 / 쿠폰</dt>
                      <dd>
                        {e.giftId} / {e.couponId}
                      </dd>
                      <dt>보낸 회원 / 받는 회원</dt>
                      <dd>
                        {e.senderId} / {e.recipientId}
                      </dd>
                      <dt>처리자</dt>
                      <dd>{e.actorId}</dd>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <SupportPager
            page={page}
            total={load.data.total}
            size={load.data.size}
            onPage={setPage}
          />
        </>
      )}
    </>
  );
}
