import { depositReview, refundLabel } from "@/lib/deposit-review";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { paymentHistoryFn } from "@/lib/payment-history.functions";
import {
  historyEnvironmentLabels,
  historyStatusLabels,
  paymentEvidenceLabel,
  paymentHistoryDefaults,
  paymentHistoryEnvironments,
  paymentHistoryQuerySchema,
  paymentHistoryReadError,
  paymentHistoryStatuses,
  paymentHistoryUrl,
  refundEvidenceLabel,
  type PaymentHistoryItem,
  type PaymentHistoryQuery,
} from "@/lib/payment-history";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportLoadState, SupportPager, supportInput, supportPanel } from "./support-ui";

const bookingLabels = {
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
};
function dateTime(value: string) {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
function HistoryFilters({
  query,
  onQuery,
}: {
  query: PaymentHistoryQuery;
  onQuery: (value: PaymentHistoryQuery) => void;
}) {
  const [draft, setDraft] = useState(query);
  const [error, setError] = useState("");
  return (
    <form
      aria-label="결제내역 검색 조건"
      className={supportPanel}
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = paymentHistoryQuerySchema.safeParse({ ...draft, page: 1 });
        if (!parsed.success) {
          setError("조회 기간을 확인해 주세요. 시작일은 종료일보다 늦을 수 없어요.");
          return;
        }
        setError("");
        onQuery(parsed.data);
      }}
    >
      <p className="text-sm text-muted-foreground">예약 접수일 기준 · 한국시간</p>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="min-w-0">
          시작일
          <input
            className={supportInput}
            type="date"
            value={draft.from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />
        </label>
        <label className="min-w-0">
          종료일
          <input
            className={supportInput}
            type="date"
            value={draft.to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
        </label>
        <label className="min-w-0">
          상태
          <select
            className={supportInput}
            value={draft.status}
            onChange={(event) =>
              setDraft({ ...draft, status: event.target.value as PaymentHistoryQuery["status"] })
            }
          >
            {paymentHistoryStatuses.map((status) => (
              <option key={status} value={status}>
                {historyStatusLabels[status]}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          기록 구분
          <select
            className={supportInput}
            value={draft.environment}
            onChange={(event) =>
              setDraft({
                ...draft,
                environment: event.target.value as PaymentHistoryQuery["environment"],
              })
            }
          >
            {paymentHistoryEnvironments.map((environment) => (
              <option key={environment} value={environment}>
                {historyEnvironmentLabels[environment]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">조회</Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setDraft(paymentHistoryDefaults);
            setError("");
            onQuery(paymentHistoryDefaults);
          }}
        >
          조건 초기화
        </Button>
      </div>
    </form>
  );
}
function HistoryItem({ item, query }: { item: PaymentHistoryItem; query: PaymentHistoryQuery }) {
  return (
    <li className={supportPanel} data-testid={`payment-history-${item.id}`}>
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="min-w-0 max-w-full break-words font-semibold">
          {item.counselorName ?? "상담 예약"}
        </h3>
        <span>{depositReview(item) || bookingLabels[item.status]}</span>
      </div>
      <p>
        {item.booking_date} {item.booking_time.slice(0, 5)} 상담
      </p>
      <p>
        {item.party_size}명 · {item.duration_min}분
      </p>
      <dl className="space-y-2 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <dt>예약 금액</dt>
          <dd>{item.price.toLocaleString("ko-KR")}원</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt>결제 상태</dt>
          <dd>{depositReview(item) || historyStatusLabels[item.payment_status]}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt>기록 구분</dt>
          <dd>{historyEnvironmentLabels[item.payment_environment]}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt>확인 근거</dt>
          <dd>{paymentEvidenceLabel(item)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt>접수일</dt>
          <dd>{dateTime(item.created_at)}</dd>
        </div>
        {item.paid_at && (
          <div className="flex flex-wrap justify-between gap-2">
            <dt>결제 기록일</dt>
            <dd>{dateTime(item.paid_at)}</dd>
          </div>
        )}
        {item.cancelled_at && (
          <div className="flex flex-wrap justify-between gap-2">
            <dt>취소 기록일</dt>
            <dd>{dateTime(item.cancelled_at)}</dd>
          </div>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          <dt>환불</dt>
          <dd>
            {item.confirmation_basis === "bank_verified"
              ? refundLabel(item) || refundEvidenceLabel(item)
              : refundEvidenceLabel(item)}
            {item.refund_amount != null ? ` · ${item.refund_amount.toLocaleString("ko-KR")}원` : ""}
          </dd>
        </div>
        {item.refunded_at && (
          <div className="flex flex-wrap justify-between gap-2">
            <dt>환불 기록일</dt>
            <dd>{dateTime(item.refunded_at)}</dd>
          </div>
        )}
      </dl>
      <Button variant="outline" asChild>
        <Link
          to="/booking/$bookingId"
          params={{ bookingId: item.id }}
          search={{ historyReturn: paymentHistoryUrl(query) }}
        >
          예약 상세
        </Link>
      </Button>
    </li>
  );
}
function AccountHistory({
  ownerId,
  query,
  onQuery,
}: {
  ownerId: string;
  query: PaymentHistoryQuery;
  onQuery: (value: PaymentHistoryQuery) => void;
}) {
  const read = useServerFn(paymentHistoryFn);
  const key = paymentHistoryUrl(query);
  const loaded = useCommunityLoad(
    `${ownerId}:${key}`,
    true,
    async () => {
      const result = await read({ data: query });
      if (result.actorId !== ownerId || result.page !== query.page || result.size !== 10)
        throw Error(paymentHistoryReadError);
      return result;
    },
    true,
    false,
    () => paymentHistoryReadError,
  );
  return (
    <>
      <HistoryFilters key={key} query={query} onQuery={onQuery} />
      <SupportLoadState loading={loaded.loading} error={loaded.error} reload={loaded.reload} />
      {loaded.data && !loaded.loading && (
        <section aria-label="결제내역 결과" className="space-y-4">
          <h2 className="text-lg font-semibold">내 기록 {loaded.data.total}개</h2>
          <p className="text-sm text-muted-foreground">
            저장된 결제·취소·환불 상태입니다. 확인 근거와 기록일을 함께 확인해 주세요.
          </p>
          {loaded.data.items.length ? (
            <ul className="space-y-4">
              {loaded.data.items.map((item) => (
                <HistoryItem key={item.id} item={item} query={query} />
              ))}
            </ul>
          ) : (
            <p>{query.page > 1 ? "이 페이지에는 내역이 없어요." : "조건에 맞는 내역이 없어요."}</p>
          )}
          {query.page > Math.max(1, Math.ceil(loaded.data.total / 10)) && (
            <Button variant="outline" onClick={() => onQuery({ ...query, page: 1 })}>
              첫 페이지로
            </Button>
          )}
          <SupportPager
            page={query.page}
            total={loaded.data.total}
            size={10}
            onPage={(page) => onQuery({ ...query, page })}
          />
        </section>
      )}
    </>
  );
}
export function PaymentHistoryPage({
  query,
  onQuery,
}: {
  query: PaymentHistoryQuery;
  onQuery: (value: PaymentHistoryQuery) => void;
}) {
  const { user, loading } = useAuth();
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto min-w-0 max-w-3xl space-y-6 px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">결제내역</h1>
          <Link to="/mypage" className="underline">
            마이페이지
          </Link>
        </div>
        {loading ? (
          <p role="status">로그인 상태 확인 중입니다.</p>
        ) : user ? (
          <AccountHistory key={user.id} ownerId={user.id} query={query} onQuery={onQuery} />
        ) : (
          <div className={supportPanel}>
            <p>내 결제내역을 확인하려면 로그인해 주세요.</p>
            <Button asChild>
              <Link to="/login" search={{ redirectTo: paymentHistoryUrl(query) }}>
                로그인
              </Link>
            </Button>
          </div>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
