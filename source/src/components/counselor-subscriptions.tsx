import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import {
  alertDate,
  alertError,
  alertKinds,
  alertKindLabels,
  alertLocalInput,
  safeCounselorAlertReadError,
  type AlertKind,
  type AlertManagement,
  type CounselorAlert,
  type CounselorSubscription,
} from "@/lib/counselor-subscriptions";
import * as api from "@/lib/counselor-subscriptions.functions";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportInput, supportPanel } from "./support-ui";
function Account({ path, children }: { path: string; children: (owner: string) => ReactNode }) {
  const { user, loading, error } = useAuth();
  if (loading) return <p role="status">계정 확인 중</p>;
  if (error) return <SupportFeedback error={error} />;
  if (!user)
    return (
      <p>
        <a className="underline" href={`/login?redirectTo=${encodeURIComponent(path)}`}>
          로그인
        </a>{" "}
        후 알림을 신청할 수 있어요.
      </p>
    );
  return <div key={user.id}>{children(user.id)}</div>;
}
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-8 pb-28">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav className="flex flex-wrap gap-4 underline" aria-label="관심 알림 메뉴">
          <a href="/mypage">마이페이지</a>
          <a href="/subscriptions">내 관심 알림</a>
          <a href="/counselors">선생님 찾기</a>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
async function own<T extends { actorId: string }>(owner: string, work: Promise<T>) {
  const result = await work;
  if (result.actorId !== owner) throw new Error("계정이 변경되었습니다.");
  return result;
}
export function CounselorSubscriptionActions({
  counselorId,
  returnPath,
  onlyKind,
  id,
  hideReturnEvents = false,
}: {
  counselorId: string;
  returnPath?: string;
  onlyKind?: AlertKind;
  id?: string;
  hideReturnEvents?: boolean;
}) {
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={`${supportPanel} scroll-mt-24`}
      aria-label="관심 알림"
    >
      <h2 className="font-semibold">관심 알림</h2>
      <p className="text-sm">
        신청한 소식은 앱 알림함에서 확인할 수 있어요. 찜과는 별도로 신청해 주세요.
      </p>
      <Account path={returnPath ?? `/counselors/${counselorId}`}>
        {(owner) => (
          <Subscriptions
            owner={owner}
            counselorId={counselorId}
            onlyKind={onlyKind}
            hideReturnEvents={hideReturnEvents}
          />
        )}
      </Account>
    </section>
  );
}
export function SubscriptionsPage() {
  return (
    <Frame title="내 관심 알림">
      <Account path="/subscriptions">{(owner) => <Subscriptions owner={owner} />}</Account>
    </Frame>
  );
}
function Subscriptions({
  owner,
  counselorId,
  onlyKind,
  hideReturnEvents = false,
}: {
  owner: string;
  counselorId?: string;
  onlyKind?: AlertKind;
  hideReturnEvents?: boolean;
}) {
  const list = useCommunityLoad(
    `subscriptions:${owner}:${counselorId ?? "all"}`,
    true,
    () => own(owner, api.subscriptionListFn({ data: { counselorId: counselorId ?? null } })),
    true,
    false,
    safeCounselorAlertReadError,
  );
  const items: CounselorSubscription[] = counselorId
    ? alertKinds
        .filter((kind) => !onlyKind || kind === onlyKind)
        .map(
          (kind) =>
            list.data?.items.find((item) => item.kind === kind) ?? {
              counselorId,
              counselorName: null,
              available: true,
              kind,
              active: false,
              revision: 0,
            },
        )
    : (list.data?.items ?? []);
  return (
    <div className="space-y-3">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <>
          {list.data.events
            .filter((event) => !hideReturnEvents || event.kind !== "return")
            .filter((event) => !onlyKind || event.kind === onlyKind)
            .map((event) => (
              <p key={event.id} className="text-sm" data-testid="counselor-upcoming-alert">
                <a className="underline" href={`/counselor-events/${event.id}`}>
                  {event.kind === "return" ? "휴가 일정" : "특가 알림 시험"}
                  {event.isTest && " · 합성 시험"}
                </a>{" "}
                {alertDate(event.startsAt)} ~ {alertDate(event.endsAt)}
              </p>
            ))}
          {items.length === 0 && <p>신청한 관심 알림이 없어요.</p>}
          {items.map((item) => (
            <SubscriptionToggle
              key={`${item.counselorId}:${item.kind}:${item.revision}`}
              owner={owner}
              value={item}
              refresh={list.reload}
              showName={!counselorId}
            />
          ))}
        </>
      )}
    </div>
  );
}
function SubscriptionToggle({
  owner,
  value,
  refresh,
  showName,
}: {
  owner: string;
  value: CounselorSubscription;
  refresh: () => void;
  showName: boolean;
}) {
  const mutation = useSupportMutation(owner);
  const change = () => {
    const data = {
      counselorId: value.counselorId,
      kind: value.kind,
      active: !value.active,
      revision: value.revision,
    };
    void mutation.run(
      `subscription:${value.counselorId}:${value.kind}`,
      data,
      (requestId) => own(owner, api.subscriptionSetFn({ data: { ...data, requestId } })),
      () => {
        refresh();
        announceCommunityChange();
      },
    );
  };
  return (
    <div
      className="space-y-2 rounded-lg border p-3"
      data-testid={`subscription-${value.counselorId}-${value.kind}`}
    >
      {showName && <p>{value.available ? value.counselorName : "현재 볼 수 없는 선생님"}</p>}
      <p className="font-medium">{alertKindLabels[value.kind]}</p>
      {value.kind === "flash_trial" && (
        <p className="text-sm text-muted-foreground">
          시험 일정과 시험 재고의 재개 소식을 받아요. 실제 판매·결제는 진행하지 않아요.
        </p>
      )}
      <p data-testid="subscription-state">{value.active ? "신청 중" : "신청 안 함"}</p>
      <Button
        type="button"
        onClick={change}
        disabled={mutation.pending || (!value.available && !value.active)}
      >
        {value.active ? "알림 해제" : "알림 신청"}
      </Button>
      <SupportFeedback {...mutation} />
    </div>
  );
}
export function CounselorAlertsPage() {
  return (
    <Frame title="휴가·알림 관리">
      <Account path="/counselor-alerts">{(owner) => <Manager owner={owner} />}</Account>
    </Frame>
  );
}
function Manager({ owner }: { owner: string }) {
  const list = useCommunityLoad(
    `alert-management:${owner}`,
    true,
    async () => {
      const data = await own(owner, api.alertManagementFn());
      if (
        typeof data.isAdmin !== "boolean" ||
        !Array.isArray(data.counselors) ||
        !Array.isArray(data.items) ||
        !Array.isArray(data.runs) ||
        data.counselors.some(
          (c) => !c || typeof c.id !== "string" || typeof c.active !== "boolean",
        ) ||
        data.items.some((item) => !item || !data.counselors.some((c) => c.id === item.counselorId))
      )
        throw Error("Incomplete management response");
      return data;
    },
    true,
    false,
    safeCounselorAlertReadError,
  );
  const [edit, setEdit] = useState<CounselorAlert | null>(null);
  const [newVersion, setNewVersion] = useState(0);
  function newDraft() {
    setEdit(null);
    setNewVersion((n) => n + 1);
  }
  const guard = useRef<() => boolean>(null);
  const current = edit ? list.data?.items.find((row) => row.id === edit.id) : undefined;
  const denied =
    list.error === alertError("ALERT_FORBIDDEN") ||
    list.error === alertError("ALERT_AUTH_REQUIRED");
  const lostEdit = !!(
    list.data &&
    edit &&
    (!current ||
      current.published ||
      current.dispatchedAt ||
      !list.data.counselors.some((c) => c.id === edit.counselorId && c.active))
  );
  useEffect(() => {
    if (denied || lostEdit) setEdit(null);
  }, [denied, lostEdit]);
  function switchTo(next: CounselorAlert | null) {
    if (next?.id === edit?.id && next?.revision === edit?.revision) return;
    if (guard.current && !guard.current()) return;
    setEdit(next);
  }
  return (
    <div className="space-y-5">
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      {list.data && (
        <p className="text-sm">
          게시한 휴가 시간에는 새 예약을 받을 수 없어요. 기존 예약과 겹치는 휴가는 게시할 수 없어요.
        </p>
      )}
      {!denied && !lostEdit && (
        <AlertEditor
          key={`${edit?.id ?? "new"}:${edit?.revision ?? newVersion}`}
          guard={guard}
          owner={owner}
          data={list.data}
          value={edit}
          latest={current}
          reset={newDraft}
          reload={list.reload}
          acceptLatest={() => {
            if (current) switchTo(current);
          }}
          saved={() => {
            newDraft();
            list.reload();
            announceCommunityChange();
          }}
        />
      )}
      {list.data && (
        <>
          {edit && (
            <Button type="button" variant="outline" onClick={() => switchTo(null)}>
              새 일정
            </Button>
          )}
          {list.data.items.length === 0 && <p>등록한 일정이 없어요.</p>}
          {list.data.items.map((event) => (
            <ManagedAlert
              key={`${event.id}:${event.revision}`}
              owner={owner}
              event={event}
              refresh={list.reload}
              edit={() => switchTo(event)}
            />
          ))}
          {list.data.isAdmin && (
            <details>
              <summary>알림 처리 기록</summary>
              {list.data.runs.length === 0 ? (
                <p>아직 처리 기록이 없어요.</p>
              ) : (
                <ul>
                  {list.data.runs.map((run) => (
                    <li key={run.id}>
                      {alertDate(run.started_at)} · 처리 {run.processed} · 알림 {run.delivered} ·
                      오류 {run.failed}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </>
      )}
    </div>
  );
}
function AlertEditor({
  owner,
  data,
  value,
  saved,
  latest,
  guard,
  reload,
  acceptLatest,
  reset,
}: {
  owner: string;
  data: AlertManagement | null;
  value: CounselorAlert | null;
  saved: () => void;
  guard: Ref<() => boolean>;
  latest?: CounselorAlert;
  reload: () => void;
  acceptLatest: () => void;
  reset: () => void;
}) {
  const defaultCounselor =
    value?.counselorId ?? data?.counselors.find((item) => item.active)?.id ?? "";
  const [chosenCounselor, setCounselor] = useState(value?.counselorId);
  const counselorId = chosenCounselor ?? defaultCounselor;
  const [kind, setKind] = useState<AlertKind>(value?.kind ?? "return");
  const [title, setTitle] = useState(value?.title ?? "");
  const [start, setStart] = useState(value ? alertLocalInput(value.startsAt) : "");
  const [end, setEnd] = useState(value ? alertLocalInput(value.endsAt) : "");
  const [isTest, setTest] = useState(value?.isTest ?? true);
  const mutation = useSupportMutation(owner);
  const lastField = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const lostTarget = !!(
    data &&
    chosenCounselor &&
    !data.counselors.some((c) => c.id === chosenCounselor && c.active)
  );
  useEffect(() => {
    if (lostTarget) reset();
  }, [lostTarget, reset]);
  const dirty =
    title !== (value?.title ?? "") ||
    start !== (value ? alertLocalInput(value.startsAt) : "") ||
    end !== (value ? alertLocalInput(value.endsAt) : "") ||
    kind !== (value?.kind ?? "return") ||
    isTest !== (value?.isTest ?? true) ||
    counselorId !== defaultCounselor;
  useImperativeHandle(
    guard,
    () => () => {
      if (mutation.pending) return false;
      if (!dirty || window.confirm("작성 중인 일정을 버리고 이동할까요?")) return true;
      lastField.current?.focus();
      return false;
    },
    [mutation.pending, dirty],
  );
  const stale = !!(value && latest && value.revision !== latest.revision);
  if (!data || lostTarget) return null;
  return (
    <form
      data-testid="alert-editor"
      className={supportPanel + " space-y-3"}
      onFocusCapture={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
          lastField.current = e.target;
      }}
      onChangeCapture={() => {
        if (!chosenCounselor && counselorId) setCounselor(counselorId);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (
          stale ||
          mutation.pending ||
          !data.counselors.some((c) => c.id === counselorId && c.active)
        )
          return;
        const input = {
          id: value?.id ?? null,
          counselorId,
          kind,
          title,
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(end).toISOString(),
          isTest: kind === "flash_trial" || isTest,
          revision: value?.revision ?? 0,
        };
        void mutation.run(
          "alert-save",
          input,
          (requestId) => api.alertSaveFn({ data: { ...input, requestId } }),
          saved,
        );
      }}
    >
      <h2 className="text-lg font-semibold">{value ? "일정 수정" : "새 일정"}</h2>
      {stale ? (
        <div role="status">
          일정이 변경됐어요.{" "}
          <Button
            type="button"
            variant="outline"
            disabled={mutation.pending}
            onClick={acceptLatest}
          >
            최신 일정 불러오기
          </Button>
        </div>
      ) : (
        mutation.error === alertError("ALERT_CONFLICT") && (
          <Button type="button" variant="outline" onClick={reload}>
            최신 일정 확인
          </Button>
        )
      )}
      <fieldset disabled={mutation.pending} className="min-w-0 space-y-3">
        <label className="block">
          선생님
          <select
            className={supportInput}
            value={counselorId}
            onChange={(event) => setCounselor(event.target.value)}
            disabled={!!value}
            required
          >
            {data.counselors
              .filter((item) => item.active || item.id === counselorId)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        <label className="block">
          종류
          <select
            className={supportInput}
            value={kind}
            onChange={(event) => setKind(event.target.value as AlertKind)}
          >
            <option value="return">휴가</option>
            <option value="flash_trial">특가 알림 시험</option>
          </select>
        </label>
        <label className="block">
          제목
          <input
            className={supportInput}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={80}
            required
          />
        </label>
        <label className="block">
          시작
          <input
            className={supportInput}
            type="datetime-local"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            required
          />
        </label>
        <label className="block">
          종료
          <input
            className={supportInput}
            type="datetime-local"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            required
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={kind === "flash_trial" || isTest}
            disabled={kind === "flash_trial"}
            onChange={(event) => setTest(event.target.checked)}
          />
          합성 시험 일정
        </label>
        <p className="text-sm">
          저장한 뒤 따로 게시해야 적용돼요. 종료 후 신청한 고객의 앱 알림함에 알려드려요.
        </p>
        <Button
          type="submit"
          disabled={
            mutation.pending ||
            stale ||
            !data.counselors.some((c) => c.id === counselorId && c.active)
          }
        >
          일정 저장
        </Button>
      </fieldset>
      <SupportFeedback {...mutation} />
    </form>
  );
}
function ManagedAlert({
  owner,
  event,
  refresh,
  edit,
}: {
  owner: string;
  event: CounselorAlert;
  refresh: () => void;
  edit: () => void;
}) {
  const mutation = useSupportMutation(owner),
    [agreed, setAgreed] = useState(false),
    [audit, setAudit] = useState(false);
  const publish = () => {
    const data = { id: event.id, publish: !event.published, revision: event.revision };
    void mutation.run(
      `alert-publish:${event.id}`,
      data,
      (requestId) => api.alertPublishFn({ data: { ...data, requestId } }),
      () => {
        refresh();
        announceCommunityChange();
      },
    );
  };
  return (
    <article
      className={supportPanel + " space-y-3"}
      data-testid="managed-alert"
      data-event-id={event.id}
    >
      <h3 className="font-semibold">{event.title}</h3>
      <p>
        {event.counselorName} · {alertKindLabels[event.kind]}
        {event.isTest && " · 합성 시험"}
      </p>
      <p>
        {alertDate(event.startsAt)} ~ {alertDate(event.endsAt)}
      </p>
      <p>
        {event.published ? (event.phase === "ended" ? "종료" : "게시 중") : "미게시"}
        {event.dispatchedAt && " · 알림 처리됨"}
      </p>
      {event.kind === "flash_trial" && <p>실제 판매·할인은 시작되지 않아요.</p>}
      {!event.published && !event.dispatchedAt && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          {event.kind === "return"
            ? "휴가 시간의 예약 차단과 종료 알림을 확인했어요."
            : "실제 판매가 없는 시험 알림임을 확인했어요."}
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          onClick={publish}
          disabled={mutation.pending || (!event.published && (!agreed || !!event.dispatchedAt))}
        >
          {event.published ? "게시 중단" : "게시"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={event.published || !!event.dispatchedAt}
          onClick={edit}
        >
          수정
        </Button>
        <Button type="button" variant="outline" onClick={() => setAudit(!audit)}>
          변경 기록
        </Button>
        {event.published && (
          <a className="underline" href={`/counselor-events/${event.id}`}>
            알림 화면
          </a>
        )}
      </div>
      <SupportFeedback {...mutation} />
      {audit && <AlertAudit owner={owner} id={event.id} />}
    </article>
  );
}
function AlertAudit({ owner, id }: { owner: string; id: string }) {
  const list = useCommunityLoad(
    `alert-audit:${owner}:${id}`,
    true,
    () => own(owner, api.alertAuditFn({ data: { id } })),
    true,
    false,
    safeCounselorAlertReadError,
  );
  const names: Record<string, string> = {
    create: "등록",
    edit: "수정",
    publish: "게시",
    withdraw: "게시 중단",
    dispatch: "알림 처리",
  };
  return (
    <div>
      <SupportLoadState loading={list.loading} error={list.error} reload={list.reload} />
      <ul>
        {list.data?.items.map((row, index) => (
          <li key={`${row.revision}:${row.action}:${index}`}>
            {alertDate(row.createdAt)} · {names[row.action] ?? "변경"}
          </li>
        ))}
      </ul>
    </div>
  );
}
export function CounselorEventPage({ eventId }: { eventId: string }) {
  return (
    <Frame title="선생님 소식">
      <Account path={`/counselor-events/${eventId}`}>
        {(owner) => <EventDetail key={`${owner}:${eventId}`} owner={owner} id={eventId} />}
      </Account>
    </Frame>
  );
}
function EventDetail({ owner, id }: { owner: string; id: string }) {
  const detail = useCommunityLoad(
    `counselor-event:${owner}:${id}`,
    true,
    () => own(owner, api.alertGetFn({ data: { id } })),
    true,
    false,
    safeCounselorAlertReadError,
  );
  const event = detail.data?.event;
  return (
    <div>
      <SupportLoadState loading={detail.loading} error={detail.error} reload={detail.reload} />
      {event && (
        <article className={supportPanel + " space-y-3"} data-testid="counselor-event-detail">
          <h2 className="text-xl font-semibold">{event.title}</h2>
          <p>
            {event.counselorName} · {alertKindLabels[event.kind]}
            {event.isTest && " · 합성 시험"}
          </p>
          <p>
            {alertDate(event.startsAt)} ~ {alertDate(event.endsAt)}
          </p>
          <p>
            {event.phase === "ended"
              ? "종료된 일정이에요."
              : event.phase === "active"
                ? "진행 중인 일정이에요."
                : "예정된 일정이에요."}
          </p>
          {event.kind === "flash_trial" ? (
            <p>시험 알림입니다. 실제 판매나 할인은 시작되지 않았어요.</p>
          ) : (
            <p>현재 예약 가능한 시간은 예약 화면에서 확인해 주세요.</p>
          )}
          <div className="flex flex-wrap gap-4 underline">
            <a href={`/counselors/${event.counselorId}`}>선생님 소개</a>
            {event.kind === "return" && (
              <a href={`/consult?tarotistId=${event.counselorId}`}>예약 시간 보기</a>
            )}
          </div>
        </article>
      )}
    </div>
  );
}
