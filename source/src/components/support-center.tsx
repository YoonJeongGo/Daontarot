import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { Button } from "@/components/ui/button";
import { PublicSupportHours } from "./public-support-hours";
import { SupportTopicHelp, SupportTopicSelect } from "./support-topic-help";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import {
  createSupportTicketFn,
  getSupportSettingsFn,
  listSupportTicketsFn,
  listAdminSupportTicketsFn,
  getSupportTicketFn,
  sendSupportMessageFn,
  setSupportTicketStatusFn,
} from "@/lib/support.functions";
import {
  supportTopicLabels,
  supportStatusLabels,
  type SupportTopic,
  type SupportStatus,
} from "@/lib/support-types";
import {
  SupportFrame,
  AuthConnectionRetry,
  AdminVerificationRetry,
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "@/components/support-ui";
import { supportDate } from "@/lib/support-format";
import { supportTicketReturn } from "@/lib/support-ticket-navigation";

export function SupportHome({ initialTopic }: { initialTopic?: SupportTopic } = {}) {
  const { user, loading, error } = useAuth();
  const getSettings = useServerFn(getSupportSettingsFn);
  const settings = useCommunityLoad("support:settings", true, () => getSettings());
  return (
    <SupportFrame title="고객센터">
      <section className={supportPanel} aria-label="고객센터 운영 안내">
        <h2 className="text-lg font-semibold">운영 안내</h2>
        <SupportLoadState {...settings} />
        {settings.data && (
          <>
            <p className="whitespace-pre-wrap break-words">
              {settings.data.introduction ||
                "다온신타로 이용 중 궁금한 점을 문의해 주세요. 문의 내용은 본인과 관리자만 확인합니다."}
            </p>
          </>
        )}
        <PublicSupportHours />
      </section>
      <p className="text-sm text-muted-foreground">
        이곳은 서비스 이용 문의 창구입니다. 상담사와의 상담 채팅이나 실시간 답변 서비스가 아닙니다.
        답변은 내 문의 상세에서 확인할 수 있습니다.
      </p>
      {!loading && !error && user ? (
        <CustomerSupport key={user.id} ownerId={user.id} initialTopic={initialTopic} />
      ) : (
        <GuestSupport
          key={initialTopic ?? ""}
          initialTopic={initialTopic}
          error={error}
          loading={loading}
        />
      )}
    </SupportFrame>
  );
}
function GuestSupport({
  initialTopic,
  error,
  loading,
}: {
  initialTopic?: SupportTopic;
  error?: string | null;
  loading: boolean;
}) {
  const [chosen, setChosen] = useState<SupportTopic | undefined>(initialTopic);
  const topic = chosen ?? "booking";
  return (
    <section className={supportPanel} aria-label="문의 안내">
      <SupportTopicSelect value={topic} onChange={setChosen} disabled={loading} />
      <SupportTopicHelp topic={topic} disabled={loading} />
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : (
        <SupportSignIn redirectTo={supportTicketReturn({ topic: chosen })} />
      )}
    </section>
  );
}
export function CustomerSupport({
  ownerId,
  initialTopic,
}: {
  ownerId: string;
  initialTopic?: SupportTopic;
}) {
  const create = useServerFn(createSupportTicketFn);
  const mutation = useSupportMutation(ownerId);
  const [topic, setTopic] = useState<SupportTopic>(initialTopic ?? "booking");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [createdId, setCreatedId] = useState<string | null>(null);
  return (
    <>
      <section className={supportPanel}>
        <h2 className="text-lg font-semibold">
          {topic === "onboarding" ? "입점 문의 접수" : "새 문의 접수"}
        </h2>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = { topic, subject: subject.trim(), body: body.trim() };
            void mutation.run(
              "create",
              data,
              (requestId) => create({ data: { ...data, requestId } }),
              (result) => {
                setCreatedId(result.ticketId);
                setSubject("");
                setBody("");
                announceCommunityChange();
              },
            );
          }}
        >
          <SupportTopicSelect value={topic} onChange={setTopic} disabled={mutation.pending} />
          <SupportTopicHelp topic={topic} />
          <label className="block">
            문의 제목
            <input
              data-testid="support-subject"
              className={supportInput}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              required
              maxLength={160}
              disabled={mutation.pending}
            />
          </label>
          <label className="block">
            문의 내용
            <textarea
              data-testid="support-body"
              className={supportInput}
              rows={6}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
              maxLength={5000}
              disabled={mutation.pending}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            비밀번호, 인증번호, 카드 정보는 적지 마세요. 문의는 시간당 최대 5건 접수할 수 있습니다.
          </p>
          <Button
            data-testid="support-submit"
            disabled={mutation.pending || !subject.trim() || !body.trim()}
            type="submit"
          >
            {mutation.pending ? "접수 중…" : "문의 접수"}
          </Button>
        </form>
        <SupportFeedback {...mutation} />
        {createdId && (
          <p role="status">
            문의가 접수되었습니다.{" "}
            <Link className="underline" to="/support/$ticketId" params={{ ticketId: createdId }}>
              접수한 문의 보기
            </Link>
          </p>
        )}
      </section>
      <SupportTicketList ownerId={ownerId} />
    </>
  );
}
export function SupportTicketList({
  ownerId,
  admin = false,
}: {
  ownerId: string;
  admin?: boolean;
}) {
  const list = useServerFn(listSupportTicketsFn);
  const listAdmin = useServerFn(listAdminSupportTicketsFn);
  const [status, setStatus] = useState<SupportStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const result = useCommunityLoad(
    `support:list:${ownerId}:${admin}:${status}:${search}:${page}`,
    true,
    () => (admin ? listAdmin : list)({ data: { status, query: search, page } }),
  );
  return (
    <section className={supportPanel}>
      <h2 className="text-lg font-semibold">{admin ? "전체 문의" : "내 문의"}</h2>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(query.trim());
          setPage(1);
        }}
      >
        <label>
          처리 상태
          <select
            className={supportInput}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as SupportStatus | "all");
              setPage(1);
            }}
          >
            <option value="all">전체 상태</option>
            {Object.entries(supportStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 flex-1">
          문의 제목 검색
          <input
            className={supportInput}
            maxLength={100}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outline">
          검색
        </Button>
      </form>
      <SupportLoadState {...result} />
      {result.data && (
        <>
          {result.data.items.length === 0 ? (
            <p>조건에 맞는 문의가 없습니다.</p>
          ) : (
            <ul className="divide-y">
              {result.data.items.map((ticket) => (
                <li key={ticket.id} className="py-4" data-testid="support-ticket-row">
                  <Link
                    className="font-semibold underline break-words"
                    to="/support/$ticketId"
                    params={{ ticketId: ticket.id }}
                  >
                    {ticket.subject}
                  </Link>
                  <p className="mt-1 text-sm">
                    {supportTopicLabels[ticket.topic]} · {supportStatusLabels[ticket.status]} ·{" "}
                    {supportDate(ticket.updatedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <SupportPager {...result.data} onPage={setPage} />
        </>
      )}
    </section>
  );
}
export function AdminSupport() {
  const access = useAdminAccess();
  return (
    <SupportFrame title="고객 문의 관리">
      {access.loading ? (
        <p role="status">권한 확인 중입니다.</p>
      ) : access.connectionError ? (
        <AuthConnectionRetry message={access.connectionError} />
      ) : access.verificationFailed ? (
        <AdminVerificationRetry onRetry={access.reload} />
      ) : !access.isAdmin || !access.userId ? (
        <p role="alert">관리자만 고객 문의를 관리할 수 있습니다.</p>
      ) : (
        <>
          <p>
            고객 문의의 본문은 관리자에게만 공개됩니다. 운영 조회 권한만으로는 접근할 수 없습니다.
          </p>
          <Link to="/admin/support-content" className="underline">
            FAQ·공지·정책·운영 안내 관리
          </Link>
          <SupportTicketList key={access.userId} ownerId={access.userId} admin />
        </>
      )}
    </SupportFrame>
  );
}
export function SupportTicketPage({ ticketId }: { ticketId: string }) {
  const { user, loading, error } = useAuth();
  return (
    <SupportFrame title="문의 상세">
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <SupportTicketThread key={`${user.id}:${ticketId}`} ownerId={user.id} ticketId={ticketId} />
      ) : (
        <SupportSignIn redirectTo={`/support/${ticketId}`} />
      )}
    </SupportFrame>
  );
}
export function SupportTicketThread({ ownerId, ticketId }: { ownerId: string; ticketId: string }) {
  const get = useServerFn(getSupportTicketFn);
  const send = useServerFn(sendSupportMessageFn);
  const updateStatus = useServerFn(setSupportTicketStatusFn);
  const [page, setPage] = useState(1);
  const [body, setBody] = useState("");
  const [statusChoice, setStatusChoice] = useState<{
    value: SupportStatus;
    revision: number;
  } | null>(null);
  const mutation = useSupportMutation(ownerId);
  const result = useCommunityLoad(`support:ticket:${ownerId}:${ticketId}:${page}`, true, () =>
    get({ data: { ticketId, page } }),
  );
  const statusConflict =
    !!statusChoice && !!result.data && statusChoice.revision !== result.data.ticket.revision;
  const canSaveStatus =
    result.data?.canManage &&
    statusChoice &&
    !statusConflict &&
    statusChoice.value !== result.data.ticket.status;
  return (
    <>
      <SupportLoadState {...result} />
      <SupportFeedback {...mutation} />
      {result.data && (
        <>
          <section className={supportPanel}>
            <h2 className="text-xl font-semibold break-words" data-testid="support-ticket-title">
              {result.data.ticket.subject}
            </h2>
            <p>
              {supportTopicLabels[result.data.ticket.topic]} ·{" "}
              <span data-testid="support-ticket-state">
                {supportStatusLabels[result.data.ticket.status]}
              </span>
            </p>
            <p className="text-sm">
              접수 {supportDate(result.data.ticket.createdAt)} · 최근 변경{" "}
              {supportDate(result.data.ticket.updatedAt)}
            </p>
            {result.data.canManage && (
              <form
                className="flex flex-wrap gap-3 items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canSaveStatus || !statusChoice) return;
                  const data = {
                    ticketId,
                    status: statusChoice.value,
                    expectedRevision: statusChoice.revision,
                  };
                  void mutation.run(
                    `status:${ticketId}`,
                    data,
                    (requestId) => updateStatus({ data: { ...data, requestId } }),
                    () => {
                      setStatusChoice(null);
                      announceCommunityChange();
                    },
                  );
                }}
              >
                <label>
                  처리 상태 변경
                  <select
                    data-testid="support-status"
                    className={supportInput}
                    value={statusChoice?.value ?? result.data.ticket.status}
                    onChange={(e) => {
                      mutation.clear();
                      setStatusChoice({
                        value: e.target.value as SupportStatus,
                        revision: result.data!.ticket.revision,
                      });
                    }}
                    disabled={mutation.pending}
                  >
                    {Object.entries(supportStatusLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  type="submit"
                  data-testid="support-status-save"
                  disabled={mutation.pending || !canSaveStatus}
                >
                  상태 저장
                </Button>
                {statusChoice && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => {
                      setStatusChoice(null);
                      mutation.clear();
                    }}
                  >
                    선택 초기화
                  </Button>
                )}
                {mutation.error && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={result.reload}
                  >
                    최신 상태 확인
                  </Button>
                )}
                {statusConflict && (
                  <p role="alert" className="w-full text-sm">
                    문의가 변경되었습니다. 현재 상태를 확인하고 다시 선택해 주세요.
                  </p>
                )}
                <Link className="underline" to="/admin/support">
                  전체 문의 관리
                </Link>
              </form>
            )}
          </section>
          <section className={supportPanel} aria-label="문의와 답변">
            <h2 className="text-lg font-semibold">문의와 답변</h2>
            <ol className="space-y-4">
              {result.data.messages.map((message) => (
                <li
                  key={message.id}
                  className={`rounded-md border p-4 ${message.authorRole === "staff" ? "bg-muted" : ""}`}
                >
                  <p className="text-sm font-semibold">
                    {message.authorRole === "staff" ? "운영팀 답변" : "문의 작성자"} ·{" "}
                    {supportDate(message.createdAt)}
                  </p>
                  <p
                    className="mt-2 whitespace-pre-wrap break-words"
                    data-testid="support-message-body"
                  >
                    {message.body}
                  </p>
                </li>
              ))}
            </ol>
            <SupportPager
              page={page}
              total={result.data.messageTotal}
              size={result.data.size}
              onPage={setPage}
            />
          </section>
          <section className={supportPanel}>
            <h2 className="text-lg font-semibold">
              {result.data.canManage ? "답변 작성" : "추가 문의"}
            </h2>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                const data = { ticketId, body: body.trim() };
                void mutation.run(
                  `message:${ticketId}`,
                  data,
                  (requestId) => send({ data: { ...data, requestId } }),
                  (sent) => {
                    setBody("");
                    setPage(sent.page);
                    announceCommunityChange();
                  },
                );
              }}
            >
              <label className="block">
                추가 메시지
                <textarea
                  data-testid="support-message"
                  className={supportInput}
                  rows={5}
                  required
                  maxLength={5000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  disabled={mutation.pending}
                />
              </label>
              <p className="text-sm text-muted-foreground">
                추가 문의를 보내면 해결·종료된 문의도 다시 접수 상태가 됩니다. 일반 계정은 최초 문의
                내용을 포함해 시간당 30개 메시지까지 보낼 수 있습니다.
              </p>
              <Button
                type="submit"
                data-testid="support-message-submit"
                disabled={mutation.pending || !body.trim()}
              >
                {mutation.pending
                  ? "전송 중…"
                  : result.data.canManage
                    ? "답변 등록"
                    : "추가 문의 보내기"}
              </Button>
            </form>
          </section>
          <details className={supportPanel}>
            <summary>최근 처리 이력</summary>
            <ul className="space-y-2">
              {result.data.events.map((event) => (
                <li key={event.id} className="text-sm">
                  {supportDate(event.createdAt)} ·{" "}
                  {event.action === "ticket_created"
                    ? "문의 접수"
                    : event.action === "message_added"
                      ? "메시지 등록"
                      : "상태 변경"}
                  {event.nextStatus ? ` · ${supportStatusLabels[event.nextStatus]}` : ""}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </>
  );
}
