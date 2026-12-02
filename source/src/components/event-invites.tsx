import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { supportRequestId, useSupportMutation } from "@/lib/support-client";
import { eventDate, type EventSearch } from "@/lib/site-events";
import {
  inviteActionLabels,
  inviteHref,
  inviteRuleVersion,
  inviteVisitId,
  safeInviteError,
  type InviteAudit,
} from "@/lib/event-invites";
import * as api from "@/lib/event-invites.functions";
import { siteEventAdminListFn } from "@/lib/site-events.functions";
import { Button } from "./ui/button";
import { PublicShareControls } from "./public-share-controls";
import { eventShareUrl } from "@/lib/public-share";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

function Rule() {
  return (
    <p className="text-sm text-muted-foreground">
      시험 참여 기준 1: 로그인 후 직접 참여하면 조건을 충족합니다. 방문·로그인만으로는 참여되지
      않습니다. 금전·쿠폰·포인트 보상은 없으며 취소 후 다시 참여할 수 없습니다.
    </p>
  );
}
function History({ rows }: { rows: InviteAudit[] }) {
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">처리 내역</h3>
      {rows.length ? (
        <ol className="space-y-2">
          {rows.map((row, index) => (
            <li key={`${row.createdAt}:${row.action}:${index}`} className="break-words text-sm">
              <span>
                {inviteActionLabels[row.action] ?? "처리"} · {eventDate(row.createdAt)}
              </span>
              <p>{row.reason}</p>
              {row.actorId && <p>처리 계정: {row.actorId}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <p>아직 처리 내역이 없습니다.</p>
      )}
    </section>
  );
}
function ReasonAction({
  title,
  pending,
  submit,
}: {
  title: string;
  pending: boolean;
  submit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim()) submit(reason.trim());
      }}
    >
      <label className="block">
        {title} 사유
        <input
          className={supportInput}
          maxLength={240}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button type="submit" variant="outline" disabled={pending || !reason.trim()}>
        {title}
      </Button>
    </form>
  );
}
export function EventInvitePanel({
  eventId,
  search,
  code,
}: {
  eventId: string;
  search: EventSearch;
  code?: string;
}) {
  const { user, loading } = useAuth();
  if (loading) return <p role="status">로그인 상태 확인 중입니다.</p>;
  return user ? (
    <CustomerInvites
      key={`${eventId}:${code ?? ""}:${user.id}`}
      owner={user.id}
      eventId={eventId}
      search={search}
      code={code}
    />
  ) : (
    <GuestInvite key={`${eventId}:${code ?? ""}`} eventId={eventId} search={search} code={code} />
  );
}
function GuestInvite({
  eventId,
  search,
  code,
}: {
  eventId: string;
  search: EventSearch;
  code?: string;
}) {
  const visit = useServerFn(api.eventInviteVisitFn);
  const [nonce] = useState(() => (code ? inviteVisitId(code) : null));
  const result = useCommunityLoad(
    `invite-visit:${eventId}:${code}:${nonce}`,
    !!code && !!nonce,
    () => visit({ data: { eventId, code: code!, visitId: nonce! } }),
    false,
    false,
    safeInviteError,
  );
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="font-semibold">초대하기</h3>
      <Rule />
      {code && <SupportLoadState {...result} />}
      <Button asChild>
        <Link to="/login" search={{ redirectTo: inviteHref(eventId, search, code) }}>
          로그인하고 {code ? "참여" : "초대"}
        </Link>
      </Button>
    </section>
  );
}
function CustomerInvites({
  owner,
  eventId,
  search,
  code,
}: {
  owner: string;
  eventId: string;
  search: EventSearch;
  code?: string;
}) {
  const dashboard = useServerFn(api.eventInviteDashboardFn),
    visit = useServerFn(api.eventInviteVisitFn),
    login = useServerFn(api.eventInviteLoginFn);
  const issue = useServerFn(api.eventInviteIssueFn),
    join = useServerFn(api.eventInviteJoinFn),
    cancel = useServerFn(api.eventInviteCancelFn),
    revoke = useServerFn(api.eventInviteRevokeFn);
  const [nonce] = useState(() => (code ? inviteVisitId(code) : null)),
    [agreed, setAgreed] = useState(false);
  const mutation = useSupportMutation(owner);
  const result = useCommunityLoad(
    `invite-owner:${owner}:${eventId}:${code ?? ""}`,
    true,
    async () => {
      const data = await dashboard({ data: { eventId, code: code ?? null } });
      if (code && nonce && data.incoming?.available && !data.incoming.loginObserved) {
        await visit({ data: { eventId, code, visitId: nonce } });
        return login({
          data: {
            eventId,
            code,
            visitId: nonce,
            requestId: await supportRequestId(`${owner}:invite-login:${eventId}:${code}`, {
              nonce,
            }),
          },
        });
      }
      return data;
    },
    true,
    false,
    safeInviteError,
  );
  const changed = () => {
    setAgreed(false);
    announceCommunityChange();
    result.reload();
  };
  const data = result.data;
  return (
    <section className="space-y-4 border-t pt-4">
      <h3 className="font-semibold">초대하기</h3>
      <Rule />
      <SupportLoadState {...result} />
      {data && (
        <>
          {!data.eventAvailable && <p>지금은 새 초대나 참여를 할 수 없습니다.</p>}
          {data.ownCode ? (
            <section className="space-y-3">
              <h4 className="font-semibold">내 초대</h4>
              <label className="block">
                내 초대 코드
                <input className={supportInput} readOnly value={data.ownCode.code} />
              </label>
              <p>{data.ownCode.state === "active" ? "사용 가능" : "철회됨"}</p>
              <p>
                방문 {data.ownCode.visits} · 로그인 {data.ownCode.logins} · 참여{" "}
                {data.ownCode.joined} · 현재 조건 충족 {data.ownCode.qualified} · 취소{" "}
                {data.ownCode.cancelled}
              </p>
              <p className="text-xs text-muted-foreground">
                방문은 주소를 연 기록이며 가입한 사람 수가 아닙니다.
              </p>
              {data.ownCode.state === "active" && (
                <>
                  <PublicShareControls
                    scopeKey={`${owner}:${eventId}:${data.ownCode.id}:${data.ownCode.revision}:${data.publicationRevision}`}
                    copyLabel="초대 주소 복사"
                    fallbackLabel="초대 주소"
                    prepare={async () => {
                      const fresh = await dashboard({ data: { eventId, code: null } });
                      if (
                        !fresh.eventAvailable ||
                        fresh.ownCode?.state !== "active" ||
                        fresh.ownCode.id !== data.ownCode?.id ||
                        fresh.ownCode.code !== data.ownCode.code
                      )
                        throw new Error("NOT_PUBLIC");
                      if (
                        fresh.publicationRevision !== data.publicationRevision ||
                        fresh.ownCode.revision !== data.ownCode.revision
                      ) {
                        result.reload();
                        throw new Error("SHARE_CHANGED");
                      }
                      return {
                        url: eventShareUrl(window.location.origin, eventId, fresh.ownCode.code),
                      };
                    }}
                  />
                  <ReasonAction
                    title="코드 철회"
                    pending={mutation.pending}
                    submit={(reason) => {
                      const row = data.ownCode!;
                      void mutation.run(
                        "invite-revoke",
                        { id: row.id, revision: row.revision, reason },
                        (requestId) =>
                          revoke({
                            data: { id: row.id, revision: row.revision, reason, requestId },
                          }),
                        changed,
                      );
                    }}
                  />
                </>
              )}
            </section>
          ) : (
            <Button
              disabled={mutation.pending || !data.eventAvailable}
              onClick={() =>
                void mutation.run(
                  "invite-issue",
                  { eventId },
                  (requestId) => issue({ data: { eventId, requestId } }),
                  changed,
                )
              }
            >
              초대 코드 만들기
            </Button>
          )}
          {data.participation ? (
            <section className="space-y-3">
              <h4 className="font-semibold">내 참여</h4>
              <p>
                {data.participation.state === "joined"
                  ? "참여 완료 · 시험 조건 충족"
                  : "참여 취소됨"}
              </p>
              <p>{eventDate(data.participation.joinedAt)}</p>
              {data.participation.state === "joined" && (
                <ReasonAction
                  title="참여 취소"
                  pending={mutation.pending}
                  submit={(reason) => {
                    const row = data.participation!;
                    void mutation.run(
                      "invite-cancel",
                      { id: row.id, revision: row.revision, reason },
                      (requestId) =>
                        cancel({ data: { id: row.id, revision: row.revision, reason, requestId } }),
                      changed,
                    );
                  }}
                />
              )}
            </section>
          ) : (
            code && (
              <section className="space-y-3">
                <h4 className="font-semibold">초대받은 이벤트</h4>
                {data.incoming?.self ? (
                  <p>내 초대 코드로는 참여할 수 없습니다.</p>
                ) : data.incoming?.available ? (
                  <>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={agreed}
                        onChange={(event) => setAgreed(event.target.checked)}
                      />
                      <span>이벤트 유의사항과 시험 참여 기준을 확인했습니다.</span>
                    </label>
                    <Button
                      disabled={!agreed || mutation.pending || !data.incoming.loginObserved}
                      onClick={() =>
                        void mutation.run(
                          "invite-join",
                          {
                            eventId,
                            code,
                            ruleVersion: inviteRuleVersion,
                            publicationRevision: data.publicationRevision,
                          },
                          (requestId) =>
                            join({
                              data: {
                                eventId,
                                code,
                                ruleVersion: inviteRuleVersion,
                                publicationRevision: data.publicationRevision,
                                requestId,
                              },
                            }),
                          changed,
                        )
                      }
                    >
                      참여하기
                    </Button>
                  </>
                ) : (
                  <p>이 초대는 현재 참여할 수 없습니다.</p>
                )}
              </section>
            )
          )}
          <History rows={data.history} />
        </>
      )}
      <SupportFeedback error={mutation.error} message={mutation.message} />
    </section>
  );
}
export function AdminEventInvitesPage() {
  const access = useAdminAccess();
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-8">
        <h1 className="text-2xl font-bold">이벤트 초대 관리</h1>
        {access.loading ? (
          <p role="status">권한 확인 중입니다.</p>
        ) : access.isAdmin && access.userId ? (
          <AdminBody key={access.userId} owner={access.userId} />
        ) : (
          <p>관리자만 이용할 수 있습니다.</p>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
function AdminBody({ owner }: { owner: string }) {
  const list = useServerFn(siteEventAdminListFn),
    get = useServerFn(api.eventInviteAdminFn),
    cancel = useServerFn(api.eventInviteAdminCancelFn),
    revoke = useServerFn(api.eventInviteAdminRevokeFn);
  const [eventId, setEventId] = useState(""),
    [listPage, setListPage] = useState(1),
    [page, setPage] = useState(1);
  const events = useCommunityLoad(
    `invite-admin-events:${owner}:${listPage}`,
    true,
    () => list({ data: { phase: "all", query: "", page: listPage } }),
    true,
    false,
    safeInviteError,
  );
  useEffect(() => {
    if (!eventId && events.data?.items[0]) setEventId(events.data.items[0].id);
  }, [events.data, eventId]);
  const result = useCommunityLoad(
    `invite-admin:${owner}:${eventId}:${page}`,
    !!eventId,
    () => get({ data: { eventId, page } }),
    true,
    false,
    safeInviteError,
  );
  const mutation = useSupportMutation(owner),
    changed = () => {
      announceCommunityChange();
      result.reload();
    };
  return (
    <>
      <Rule />
      <SupportLoadState {...events} />
      {events.data && (
        <>
          <label className="block">
            이벤트
            <select
              className={supportInput}
              value={eventId}
              onChange={(event) => {
                setEventId(event.target.value);
                setPage(1);
                mutation.clear();
              }}
            >
              <option value="">선택</option>
              {events.data.items.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.title}
                </option>
              ))}
            </select>
          </label>
          <SupportPager
            {...events.data}
            onPage={(value) => {
              setEventId("");
              setListPage(value);
            }}
          />
        </>
      )}
      <SupportLoadState {...result} />
      {result.data && (
        <>
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">초대 코드</h2>
            {!result.data.codes.length && <p>아직 초대 코드가 없습니다.</p>}
            {result.data.codes.map((code) => (
              <article key={code.id} className={supportPanel}>
                <p className="break-all">{code.code}</p>
                <p className="break-all">소유 계정: {code.ownerId}</p>
                <p>
                  {code.state === "active" ? "사용 가능" : "철회됨"} · 방문 {code.visits} · 로그인{" "}
                  {code.logins} · 참여 {code.joined} · 현재 조건 충족 {code.qualified} · 취소{" "}
                  {code.cancelled}
                </p>
                {code.state === "active" && (
                  <ReasonAction
                    title="코드 철회"
                    pending={mutation.pending}
                    submit={(reason) =>
                      void mutation.run(
                        "admin-invite-revoke",
                        { id: code.id, revision: code.revision, reason },
                        (requestId) =>
                          revoke({
                            data: { id: code.id, revision: code.revision, reason, requestId },
                          }),
                        changed,
                      )
                    }
                  />
                )}
              </article>
            ))}
          </section>
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">참여</h2>
            {!result.data.participants.length && <p>아직 참여 내역이 없습니다.</p>}
            {result.data.participants.map((participant) => (
              <article key={participant.id} className={supportPanel}>
                <p className="break-all">참여 계정: {participant.participantId}</p>
                <p>{participant.state === "joined" ? "참여 완료 · 시험 조건 충족" : "취소됨"}</p>
                <p>{eventDate(participant.joinedAt)}</p>
                {participant.state === "joined" && (
                  <ReasonAction
                    title="참여 취소"
                    pending={mutation.pending}
                    submit={(reason) =>
                      void mutation.run(
                        "admin-invite-cancel",
                        { id: participant.id, revision: participant.revision, reason },
                        (requestId) =>
                          cancel({
                            data: {
                              id: participant.id,
                              revision: participant.revision,
                              reason,
                              requestId,
                            },
                          }),
                        changed,
                      )
                    }
                  />
                )}
              </article>
            ))}
          </section>
          <SupportPager {...result.data} onPage={setPage} />
          <History rows={result.data.history} />
          <p className="text-xs text-muted-foreground">
            최근 처리 내역 {result.data.historyLimit}개까지 표시합니다.
          </p>
        </>
      )}
      <SupportFeedback error={mutation.error} message={mutation.message} />
    </>
  );
}
