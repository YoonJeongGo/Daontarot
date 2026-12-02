import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { alertDate, alertLocalInput } from "@/lib/counselor-subscriptions";
import {
  safeTrialFlashReadError,
  trialFlashPhases,
  trialFlashClaimStatuses,
  type TrialFlashSale,
  type TrialFlashClaim,
  type TrialFlashManagement,
} from "@/lib/trial-flash";
import * as api from "@/lib/trial-flash.functions";
import { PublicTrialFlashDetail, PublicTrialFlashList } from "./trial-flash-public";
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
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl min-w-0 break-words space-y-5 px-4 py-8 pb-28">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav aria-label="시험 특가 메뉴" className="flex flex-wrap gap-4 underline">
          <a href="/trial-deals">시험 특가</a>
          <a href="/trial-deals/mine">내 신청</a>
          <a href="/subscriptions">알림 구독</a>
          <a href="/mypage">마이페이지</a>
        </nav>
        <p className="text-sm">실제 결제나 예약 확정 없이 수량만 시험 신청해요.</p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function Account({ path, children }: { path: string; children: (owner: string) => ReactNode }) {
  const { user, loading, error } = useAuth();
  if (loading) return <p role="status">계정 확인 중</p>;
  if (error) return <SupportFeedback error={error} />;
  if (!user)
    return (
      <a className="underline" href={`/login?redirectTo=${encodeURIComponent(path)}`}>
        로그인
      </a>
    );
  return <div key={user.id}>{children(user.id)}</div>;
}
async function owned<T extends { actorId: string }>(owner: string, request: Promise<T>) {
  const result = await request;
  if (result.actorId !== owner) throw new Error("계정이 변경되었습니다.");
  return result;
}
function useTimerRefresh(reload: () => void) {
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [reload]);
}
const money = (v: number) => v.toLocaleString("ko-KR") + "원";
export function TrialFlashListPage({ page = 1, mine = false }: { page?: number; mine?: boolean }) {
  return (
    <Frame title={mine ? "내 시험 신청" : "특가"}>
      {mine ? (
        <Account path="/trial-deals/mine">
          {(owner) => <Listing owner={owner} page={page} mine={mine} />}
        </Account>
      ) : (
        <PublicTrialFlashList page={page} />
      )}
    </Frame>
  );
}
function Listing({ owner, page, mine }: { owner: string; page: number; mine: boolean }) {
  const list = useCommunityLoad(
    `flash-list:${owner}:${page}:${mine}`,
    true,
    () => owned(owner, api.trialFlashListFn({ data: { page, mine } })),
    true,
    false,
    safeTrialFlashReadError,
  );
  useTimerRefresh(list.reload);
  useEffect(() => {
    if (list.data && list.data.page !== page)
      window.history.replaceState(
        null,
        "",
        `${mine ? "/trial-deals/mine" : "/trial-deals"}?page=${list.data.page}`,
      );
  }, [list.data, page, mine]);
  return (
    <div className="space-y-4">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          {list.data.items.length === 0 && <p>표시할 {mine ? "신청이" : "시험 특가가"} 없어요.</p>}
          {list.data.items.map((item) =>
            mine ? (
              <ClaimCard
                key={item.id}
                owner={owner}
                claim={item as TrialFlashClaim}
                reload={list.reload}
              />
            ) : (
              <SaleCard key={item.id} sale={item as TrialFlashSale} />
            ),
          )}
          <SupportPager
            page={list.data.page}
            total={list.data.total}
            size={list.data.size}
            onPage={(next) => {
              window.location.href = `${mine ? "/trial-deals/mine" : "/trial-deals"}?page=${next}`;
            }}
          />
        </>
      )}
    </div>
  );
}
function SaleCard({ sale }: { sale: TrialFlashSale }) {
  return (
    <article className={supportPanel} data-testid="trial-sale-card" data-sale-id={sale.id}>
      <h2 className="break-words text-lg font-semibold">
        <a href={`/trial-deals/${sale.id}`}>{sale.title}</a>
      </h2>
      <p>
        {sale.counselorName} · 예약 상담 30분 · {sale.round}회차
      </p>
      <p>
        <del>{money(sale.referencePrice)}</del> <strong>{money(sale.trialPrice)}</strong>
      </p>
      <p>
        {trialFlashPhases[sale.phase]} · 남은 수량 {sale.remaining}개
      </p>
      <p className="text-sm">
        {alertDate(sale.startsAt)} ~ {alertDate(sale.endsAt)}
      </p>
      <a className="underline" href={`/counselors/${sale.counselorId}`}>
        선생님 보기
      </a>
    </article>
  );
}
export function TrialFlashDetailPage({ saleId, page = 1 }: { saleId: string; page?: number }) {
  return (
    <Frame title="시험 특가">
      <PublicTrialFlashDetail saleId={saleId} page={page}>
        <Account path={`/trial-deals/${saleId}?page=${page}`}>
          {(owner) => <Detail owner={owner} saleId={saleId} />}
        </Account>
      </PublicTrialFlashDetail>
    </Frame>
  );
}
function Detail({ owner, saleId }: { owner: string; saleId: string }) {
  const list = useCommunityLoad(
    `flash-detail:${owner}:${saleId}`,
    true,
    () => owned(owner, api.trialFlashGetFn({ data: { id: saleId } })),
    true,
    false,
    safeTrialFlashReadError,
  );
  const mutation = useSupportMutation(owner);
  const [quantity, setQuantity] = useState("1"),
    [saved, setSaved] = useState<TrialFlashClaim | null>(null);
  useTimerRefresh(list.reload);
  return (
    <div className="space-y-4">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          <form
            className={supportPanel}
            data-testid="trial-claim-form"
            onSubmit={(event) => {
              event.preventDefault();
              const data = { saleId, quantity: Number(quantity) };
              void mutation.run(
                `flash-claim:${saleId}`,
                data,
                (requestId) =>
                  owned(owner, api.trialFlashClaimFn({ data: { ...data, requestId } })),
                (result) => {
                  setSaved(result.claim);
                  list.reload();
                  announceCommunityChange();
                },
              );
            }}
          >
            <p>
              1인 최대 {list.data.sale.perUserLimit}개 · 현재 {list.data.myHeld}개 확보 중
            </p>
            <p>
              확보 후 {list.data.sale.holdMinutes}분 또는 종료 시각에 자동 만료돼요. 취소·만료된
              수량은 다시 열려요.
            </p>
            <label className="block">
              수량
              <input
                className={supportInput}
                type="number"
                min={1}
                max={list.data.sale.perUserLimit}
                required
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </label>
            <Button
              disabled={mutation.pending || list.data.sale.phase !== "available"}
              type="submit"
            >
              시험 신청
            </Button>
            <SupportFeedback {...mutation} />
          </form>
          {saved && (
            <p role="status">
              {saved.quantity}개를 확보했어요.{" "}
              <a className="underline" href="/trial-deals/mine">
                내 신청 보기
              </a>
            </p>
          )}
        </>
      )}
    </div>
  );
}
function ClaimCard({
  owner,
  claim,
  reload,
}: {
  owner: string;
  claim: TrialFlashClaim;
  reload: () => void;
}) {
  const mutation = useSupportMutation(owner);
  return (
    <article className={supportPanel} data-testid="trial-claim-card" data-claim-id={claim.id}>
      <h2 className="break-words font-semibold">{claim.snapshot.title}</h2>
      <p>
        {claim.snapshot.counselorName} · {claim.snapshot.round}회차 · 예약 상담 30분
      </p>
      <p>
        {trialFlashClaimStatuses[claim.status]} · {claim.quantity}개 · 신청 당시{" "}
        {money(claim.snapshot.trialPrice)}
      </p>
      <p>만료 {alertDate(claim.expiresAt)}</p>
      {claim.saleAvailable ? (
        <a className="underline" href={`/trial-deals/${claim.saleId}`}>
          시험 특가 보기
        </a>
      ) : (
        <p>현재 공개되지 않은 특가예요.</p>
      )}
      {claim.status === "held" && (
        <Button
          variant="outline"
          disabled={mutation.pending}
          onClick={() => {
            const data = { claimId: claim.id, revision: claim.revision };
            void mutation.run(
              `flash-cancel:${claim.id}`,
              data,
              (requestId) => owned(owner, api.trialFlashCancelFn({ data: { ...data, requestId } })),
              () => {
                reload();
                announceCommunityChange();
              },
            );
          }}
        >
          신청 취소
        </Button>
      )}
      <SupportFeedback {...mutation} />
    </article>
  );
}
export function TrialFlashManagementPage() {
  return (
    <Frame title="시험 특가 관리">
      <Account path="/counselor-trial-deals">{(owner) => <Management owner={owner} />}</Account>
    </Frame>
  );
}
function Management({ owner }: { owner: string }) {
  const list = useCommunityLoad(
    `flash-manage:${owner}`,
    true,
    () => owned(owner, api.trialFlashManagementFn()),
    true,
    false,
    safeTrialFlashReadError,
  );
  const [editing, setEditing] = useState<TrialFlashSale | null>(null),
    [previous, setPrevious] = useState<TrialFlashSale | null>(null),
    [version, setVersion] = useState(0);
  return (
    <div className="space-y-4">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          <SaleForm
            key={`${editing?.id ?? previous?.id ?? "new"}:${version}`}
            owner={owner}
            data={list.data}
            sale={editing}
            previous={previous}
            saved={() => {
              setEditing(null);
              setPrevious(null);
              setVersion((x) => x + 1);
              list.reload();
              announceCommunityChange();
            }}
          />
          <Button
            variant="outline"
            onClick={() => {
              setEditing(null);
              setPrevious(null);
              setVersion((x) => x + 1);
            }}
          >
            새 상품
          </Button>
          {list.data.items.map((sale) => (
            <ManagedCard
              key={sale.id}
              owner={owner}
              sale={sale}
              reload={list.reload}
              edit={() => {
                setEditing(sale);
                setPrevious(null);
              }}
              next={() => {
                setEditing(null);
                setPrevious(sale);
              }}
            />
          ))}
        </>
      )}
    </div>
  );
}
function SaleForm({
  owner,
  data,
  sale,
  previous,
  saved,
}: {
  owner: string;
  data: TrialFlashManagement;
  sale: TrialFlashSale | null;
  previous: TrialFlashSale | null;
  saved: () => void;
}) {
  const source = sale ?? previous;
  const mutation = useSupportMutation(owner);
  const [counselorId, setCounselor] = useState(
      source?.counselorId ?? data.counselors.find((c) => c.active)?.id ?? "",
    ),
    [title, setTitle] = useState(source?.title ?? "");
  const [start, setStart] = useState(sale ? alertLocalInput(sale.startsAt) : ""),
    [end, setEnd] = useState(sale ? alertLocalInput(sale.endsAt) : "");
  const [price, setPrice] = useState(String(source?.trialPrice ?? "")),
    [stock, setStock] = useState(String(source?.totalStock ?? "")),
    [limit, setLimit] = useState(String(source?.perUserLimit ?? "")),
    [minutes, setMinutes] = useState(String(source?.holdMinutes ?? ""));
  const counselor = data.counselors.find((c) => c.id === counselorId);
  return (
    <form
      className={supportPanel}
      data-testid="trial-sale-editor"
      onSubmit={(event) => {
        event.preventDefault();
        const values = {
          id: sale?.id ?? null,
          previousId: previous?.id ?? null,
          counselorId,
          title,
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(end).toISOString(),
          trialPrice: Number(price),
          totalStock: Number(stock),
          perUserLimit: Number(limit),
          holdMinutes: Number(minutes),
          revision: sale?.revision ?? 0,
        };
        void mutation.run(
          "trial-sale-save",
          values,
          (requestId) => owned(owner, api.trialFlashSaveFn({ data: { ...values, requestId } })),
          saved,
        );
      }}
    >
      <h2 className="font-semibold">
        {sale ? "상품 수정" : previous ? "다음 회차" : "새 시험 특가"}
      </h2>
      <label className="block">
        선생님
        <select
          className={supportInput}
          required
          disabled={!!source}
          value={counselorId}
          onChange={(event) => setCounselor(event.target.value)}
        >
          {data.counselors
            .filter((c) => c.active || c.id === counselorId)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </label>
      <p>예약 상담 30분 · 기준가 {counselor ? money(counselor.price) : "미설정"}</p>
      <label className="block">
        제목
        <input
          className={supportInput}
          maxLength={80}
          required
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label>
          시작
          <input
            className={supportInput}
            type="datetime-local"
            required
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label>
          종료
          <input
            className={supportInput}
            type="datetime-local"
            required
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        </label>
        <label>
          시험 가격
          <input
            className={supportInput}
            type="number"
            min={1}
            max={counselor?.price}
            required
            value={price}
            onChange={(event) => setPrice(event.target.value)}
          />
        </label>
        <label>
          총수량
          <input
            className={supportInput}
            type="number"
            min={1}
            max={10000}
            required
            value={stock}
            onChange={(event) => setStock(event.target.value)}
          />
        </label>
        <label>
          1인 최대 수량
          <input
            className={supportInput}
            type="number"
            min={1}
            max={20}
            required
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
          />
        </label>
        <label>
          확보 시간(분)
          <input
            className={supportInput}
            type="number"
            min={1}
            max={1440}
            required
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
        </label>
      </div>
      <p className="text-sm">기존 신청의 가격·수량·만료 시각은 바뀌지 않아요.</p>
      <Button disabled={mutation.pending} type="submit">
        {sale ? "수정 저장" : "초안 저장"}
      </Button>
      <SupportFeedback {...mutation} />
    </form>
  );
}
function ManagedCard({
  owner,
  sale,
  reload,
  edit,
  next,
}: {
  owner: string;
  sale: TrialFlashSale;
  reload: () => void;
  edit: () => void;
  next: () => void;
}) {
  const mutation = useSupportMutation(owner),
    [audit, setAudit] = useState(false),
    [agreed, setAgreed] = useState(false);
  return (
    <article className={supportPanel} data-testid="managed-trial-sale" data-sale-id={sale.id}>
      <h2 className="break-words font-semibold">{sale.title}</h2>
      <p>
        {sale.counselorName} · {sale.round}회차 · {trialFlashPhases[sale.phase]}
      </p>
      <p>
        {money(sale.trialPrice)} · 남은 수량 {sale.remaining}/{sale.totalStock}
      </p>
      <p>
        {alertDate(sale.startsAt)} ~ {alertDate(sale.endsAt)}
      </p>
      {!sale.published && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(event) => setAgreed(event.target.checked)}
          />
          시험 조건을 확인했어요.
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={mutation.pending || (!sale.published && !agreed)}
          onClick={() => {
            const values = { id: sale.id, publish: !sale.published, revision: sale.revision };
            void mutation.run(
              `trial-sale-publish:${sale.id}`,
              values,
              (requestId) =>
                owned(owner, api.trialFlashPublishFn({ data: { ...values, requestId } })),
              () => {
                reload();
                announceCommunityChange();
              },
            );
          }}
        >
          {sale.published ? "게시 중지" : "게시"}
        </Button>
        <Button variant="outline" onClick={edit}>
          수정
        </Button>
        <Button
          variant="outline"
          disabled={sale.published && sale.phase !== "ended"}
          onClick={next}
        >
          다음 회차
        </Button>
        <Button variant="outline" onClick={() => setAudit((x) => !x)}>
          처리 이력
        </Button>
        {sale.published && (
          <a className="underline" href={`/trial-deals/${sale.id}`}>
            상세 보기
          </a>
        )}
      </div>
      <SupportFeedback {...mutation} />
      {audit && <History owner={owner} id={sale.id} />}
    </article>
  );
}
function History({ owner, id }: { owner: string; id: string }) {
  const list = useCommunityLoad(
    `flash-history:${owner}:${id}`,
    true,
    () => owned(owner, api.trialFlashAuditFn({ data: { id } })),
    true,
    false,
    safeTrialFlashReadError,
  );
  const labels: Record<string, string> = {
    create: "초안 저장",
    edit: "수정",
    publish: "게시",
    stop: "게시 중지",
    claim: "시험 신청",
    cancel: "취소",
    expire: "만료",
    reopen: "수량 재개",
    dispatch: "앱 알림 처리",
    suppress: "알림 중단",
  };
  return (
    <>
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data?.items.map((item, i) => (
        <p key={i}>
          {labels[item.action] ?? "처리"} · 버전 {item.revision} · {alertDate(item.createdAt)}
        </p>
      ))}
    </>
  );
}
