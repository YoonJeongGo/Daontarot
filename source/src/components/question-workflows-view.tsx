import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/question-workflows.functions";
import {
  qwfCreateSchema,
  safeQwfReadError,
  qwfStatusLabel,
  qwfEventLabel,
  type QwfItem,
  type QwfResult,
} from "@/lib/question-workflows";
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
function Frame({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-6 pb-36">
        <Link to={admin ? "/admin" : "/mypage"} className="underline">
          뒤로
        </Link>
        <h1 className="text-2xl font-bold">{admin ? "질문 의뢰 관리" : "질문 의뢰"}</h1>
        <p className="rounded-lg border p-3 text-sm">
          시험 이용권 · 지정 상담사의 답변 1회에 사용해요. 실제 결제와 연결되지 않아요.
        </p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export function QuestionRequestsPage() {
  const { user, loading } = useAuth();
  return (
    <Frame>
      {loading ? (
        <p role="status">불러오는 중입니다.</p>
      ) : !user ? (
        <Link to="/login" search={{ redirectTo: "/question-requests" }}>
          로그인 후 확인
        </Link>
      ) : (
        <RequestBox key={user.id} owner={user.id} />
      )}
    </Frame>
  );
}
function RequestBox({ owner }: { owner: string }) {
  const [page, setPage] = useState(1),
    [ticketId, setTicket] = useState(""),
    [counselorId, setCounselor] = useState(""),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [kind, setKind] = useState<"text" | "choice">("text"),
    [options, setOptions] = useState(""),
    [inputError, setInputError] = useState<string | null>(null);
  const load = useForumLoad(
      `${owner}:qwf:${page}`,
      true,
      () => api.qwfDashboardFn({ data: { page } }),
      true,
      safeQwfReadError,
    ),
    mutation = useSupportMutation(owner);
  const data = load.data?.actorId === owner ? load.data : null;
  function action(
    item: QwfItem,
    action: "accept" | "answer" | "close",
    answer = "",
    choice: number | null = null,
  ) {
    const payload = {
      id: item.id,
      action,
      expectedRevision: item.revision,
      body: answer,
      choice,
      reason: "",
    };
    void mutation.run(
      `qwf-${item.id}`,
      payload,
      (requestId) => api.qwfActionFn({ data: { ...payload, requestId } }),
      () => load.reload(),
    );
  }
  return (
    <>
      <SupportLoadState {...load} />
      <SupportFeedback {...mutation} />
      {inputError && <p role="alert">{inputError}</p>}
      <Button variant="outline" onClick={load.reload}>
        새로고침
      </Button>
      {data && (
        <>
          {!data.enabled && (
            <p role="status">현재 의뢰를 접수하지 않아요. 기존 내역은 확인할 수 있어요.</p>
          )}
          {data.kind === "customer" && (
            <>
              <section className={supportPanel}>
                <h2 className="font-semibold">내 이용권</h2>
                {data.tickets.length ? (
                  data.tickets.map((t) => (
                    <p key={t.id}>
                      {t.title} v{t.policyVersion} ·{" "}
                      {t.state === "available"
                        ? "사용 가능"
                        : t.state === "held"
                          ? "답변 대기"
                          : "사용 완료"}
                    </p>
                  ))
                ) : (
                  <p>이용권이 없어요.</p>
                )}
              </section>
              <form
                className={supportPanel}
                onSubmit={(e) => {
                  e.preventDefault();
                  const payload = {
                    ticketId,
                    counselorId,
                    title,
                    body,
                    kind,
                    options:
                      kind === "choice"
                        ? options
                            .split("\n")
                            .map((s) => s.trim())
                            .filter(Boolean)
                        : [],
                  };
                  if (
                    !qwfCreateSchema.safeParse({ ...payload, requestId: crypto.randomUUID() })
                      .success
                  ) {
                    setInputError(
                      "이용권·상담사·질문을 확인해 주세요. 선택지는 서로 다른 2~6개가 필요해요.",
                    );
                    return;
                  }
                  setInputError(null);
                  void mutation.run(
                    "qwf-create",
                    payload,
                    (requestId) => api.qwfCreateFn({ data: { ...payload, requestId } }),
                    () => {
                      setTitle("");
                      setBody("");
                      setOptions("");
                      setTicket("");
                      setPage(1);
                      load.reload();
                    },
                  );
                }}
              >
                <h2 className="font-semibold">새 의뢰</h2>
                <p className="text-sm text-muted-foreground">
                  본문과 답변은 나와 지정 상담사가 볼 수 있어요. 답변 전 마감하면 이용권이 돌아와요.
                </p>
                <fieldset
                  disabled={mutation.pending || !data.enabled}
                  className="space-y-3 min-w-0"
                >
                  <label className="block">
                    이용권
                    <select
                      className={supportInput}
                      value={ticketId}
                      onChange={(e) => setTicket(e.target.value)}
                      required
                    >
                      <option value="">선택</option>
                      {data.tickets
                        .filter((t) => t.state === "available")
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title} v{t.policyVersion} · {t.deadlineMinutes}분
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="block">
                    상담사
                    <select
                      className={supportInput}
                      value={counselorId}
                      onChange={(e) => setCounselor(e.target.value)}
                      required
                    >
                      <option value="">선택</option>
                      {data.counselors.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.alias}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    제목
                    <input
                      className={supportInput}
                      maxLength={120}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      required
                    />
                  </label>
                  <label className="block">
                    질문
                    <textarea
                      className={supportInput}
                      rows={4}
                      maxLength={5000}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      required
                    />
                  </label>
                  <label className="block">
                    답변 방식
                    <select
                      className={supportInput}
                      value={kind}
                      onChange={(e) => setKind(e.target.value as "text" | "choice")}
                    >
                      <option value="text">서술형</option>
                      <option value="choice">선택형</option>
                    </select>
                  </label>
                  {kind === "choice" && (
                    <label className="block">
                      선택지
                      <textarea
                        className={supportInput}
                        value={options}
                        onChange={(e) => setOptions(e.target.value)}
                        placeholder="한 줄에 하나씩 입력"
                        rows={3}
                      />
                    </label>
                  )}
                  <Button type="submit" variant="gold">
                    의뢰 보내기
                  </Button>
                </fieldset>
              </form>
            </>
          )}
          <section className="space-y-4">
            <h2 className="font-semibold">
              {data.kind === "counselor" ? "받은 의뢰" : "내 의뢰"} · {data.total}건
            </h2>
            {!data.items.length && <p>의뢰가 없어요.</p>}
            {data.items.map((item) => (
              <RequestCard
                key={item.id}
                item={item}
                owner={owner}
                disabled={mutation.pending || !data.enabled}
                onAction={action}
              />
            ))}
          </section>
          <SupportPager page={data.page} size={data.size} total={data.total} onPage={setPage} />
        </>
      )}
    </>
  );
}
export function RequestCard({
  item,
  owner,
  disabled,
  onAction,
}: {
  item: QwfItem;
  owner: string;
  disabled: boolean;
  onAction?: (
    item: QwfItem,
    action: "accept" | "answer" | "close",
    body?: string,
    choice?: number | null,
  ) => void;
}) {
  const [answer, setAnswer] = useState(""),
    [choice, setChoice] = useState("");
  const counselor = item.counselorUserId === owner;
  return (
    <article className={`${supportPanel} break-words`} data-testid={`question-request-${item.id}`}>
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="font-semibold">{item.title}</h3>
        <span>{qwfStatusLabel[item.status]}</span>
      </div>
      <p className="text-sm text-muted-foreground">
        {item.ownerAlias} → {item.counselorAlias} · 정책 v{item.policyVersion}
      </p>
      <p className="text-sm">답변 기한 {new Date(item.deadlineAt).toLocaleString("ko-KR")}</p>
      <p className="whitespace-pre-wrap">{item.body}</p>
      {item.kind === "choice" && (
        <ol className="list-decimal pl-5">
          {item.options.map((option, i) => (
            <li key={i}>{option}</li>
          ))}
        </ol>
      )}
      {item.answer && (
        <section className="rounded-lg border p-3 space-y-2">
          <h4 className="font-semibold">답변</h4>
          {item.answer.choice !== null && <p>{item.options[item.answer.choice]}</p>}
          <p className="whitespace-pre-wrap">{item.answer.body}</p>
        </section>
      )}
      {item.closedReason === "expired" && <p>답변 기한이 지나 마감됐어요. 이용권을 복원했어요.</p>}
      {onAction && (
        <div className="space-y-3">
          {counselor && item.status === "requested" && (
            <Button disabled={disabled} onClick={() => onAction(item, "accept")}>
              의뢰 수락
            </Button>
          )}
          {counselor && item.status === "accepted" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onAction(item, "answer", answer, choice === "" ? null : Number(choice));
              }}
            >
              <fieldset disabled={disabled} className="space-y-3 min-w-0">
                {item.kind === "choice" && (
                  <label className="block">
                    선택 답변
                    <select
                      className={supportInput}
                      value={choice}
                      onChange={(e) => setChoice(e.target.value)}
                      required
                    >
                      <option value="">선택</option>
                      {item.options.map((o, i) => (
                        <option key={i} value={i}>
                          {o}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="block">
                  답변 내용
                  <textarea
                    className={supportInput}
                    rows={4}
                    maxLength={3000}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    required={item.kind === "text"}
                  />
                </label>
                <Button type="submit" variant="gold">
                  답변 보내기
                </Button>
              </fieldset>
            </form>
          )}
          {item.status !== "closed" && (
            <>
              <p className="text-sm text-muted-foreground">
                {item.answer
                  ? "마감해도 답변과 사용 내역은 보관돼요."
                  : "마감하면 답변을 받을 수 없고 이용권이 돌아와요."}
              </p>
              <Button variant="outline" disabled={disabled} onClick={() => onAction(item, "close")}>
                의뢰 마감
              </Button>
            </>
          )}
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-sm">처리 이력</summary>
        <ol className="text-sm space-y-1">
          {item.events.map((e) => (
            <li key={e.id}>
              {qwfEventLabel[e.kind] ?? e.kind} · {new Date(e.createdAt).toLocaleString("ko-KR")}
            </li>
          ))}
        </ol>
      </details>
    </article>
  );
}
export function AdminQuestionRequestsPage() {
  const access = useAdminAccess();
  return (
    <Frame admin>
      {access.loading ? (
        <p role="status">불러오는 중입니다.</p>
      ) : !access.isAdmin || !access.userId ? (
        <p role="alert">접근 권한이 없어요.</p>
      ) : (
        <AdminBox key={access.userId} owner={access.userId} />
      )}
    </Frame>
  );
}
export function AdminBox({ owner }: { owner: string }) {
  const [page, setPage] = useState(1),
    [title, setTitle] = useState(""),
    [minutes, setMinutes] = useState(""),
    [ownerId, setOwner] = useState(""),
    [policyId, setPolicy] = useState(""),
    [reason, setReason] = useState(""),
    [selected, setSelected] = useState(""),
    [inspection, setInspection] = useState<QwfResult | null>(null);
  const load = useForumLoad(
      `${owner}:qwf-admin:${page}`,
      true,
      () => api.qwfAdminDashboardFn({ data: { page } }),
      true,
      safeQwfReadError,
    ),
    mutation = useSupportMutation(owner),
    data = load.data?.actorId === owner ? load.data : null;
  return (
    <>
      <SupportLoadState {...load} />
      <SupportFeedback {...mutation} />
      {data && (
        <>
          <form
            className={supportPanel}
            onSubmit={(e) => {
              e.preventDefault();
              const payload = { title, deadlineMinutes: Number(minutes) };
              void mutation.run(
                "qwf-policy",
                payload,
                (requestId) => api.qwfPolicyFn({ data: { ...payload, requestId } }),
                () => {
                  setTitle("");
                  setMinutes("");
                  load.reload();
                },
              );
            }}
          >
            <h2 className="font-semibold">시험 정책</h2>
            <p className="text-sm">
              답변 1회에 이용권 1장을 사용해요. 미응답 마감은 같은 이용권을 복원해요.
            </p>
            <fieldset disabled={mutation.pending || !data.enabled} className="space-y-3 min-w-0">
              <label className="block">
                정책 이름
                <input
                  className={supportInput}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={80}
                  required
                />
              </label>
              <label className="block">
                답변 기한(분)
                <input
                  className={supportInput}
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  type="number"
                  min={1}
                  max={10080}
                  required
                />
              </label>
              <Button type="submit">정책 만들기</Button>
            </fieldset>
          </form>
          <form
            className={supportPanel}
            onSubmit={(e) => {
              e.preventDefault();
              const payload = { ownerId, policyId };
              void mutation.run(
                "qwf-issue",
                payload,
                (requestId) => api.qwfIssueFn({ data: { ...payload, requestId } }),
                () => load.reload(),
              );
            }}
          >
            <h2 className="font-semibold">이용권 발급</h2>
            <fieldset disabled={mutation.pending || !data.enabled} className="space-y-3 min-w-0">
              <label className="block">
                받을 회원
                <select
                  className={supportInput}
                  value={ownerId}
                  onChange={(e) => setOwner(e.target.value)}
                  required
                >
                  <option value="">선택</option>
                  {data.participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.alias}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                발급 정책
                <select
                  className={supportInput}
                  value={policyId}
                  onChange={(e) => setPolicy(e.target.value)}
                  required
                >
                  <option value="">선택</option>
                  {data.policies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} v{p.version} · {p.deadlineMinutes}분
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit">이용권 1장 발급</Button>
            </fieldset>
          </form>
          <section className={`${supportPanel} space-y-3`}>
            <h2 className="font-semibold">의뢰 관리 · {data.total}건</h2>
            <label className="block">
              조회할 의뢰
              <select
                className={supportInput}
                value={selected}
                disabled={mutation.pending}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setInspection(null);
                }}
              >
                <option value="">선택</option>
                {data.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.id} · {qwfStatusLabel[i.status]} · v{i.policyVersion}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              조회·처리 사유
              <textarea
                className={supportInput}
                value={reason}
                disabled={mutation.pending}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
              />
            </label>
            <Button
              disabled={mutation.pending || !selected || reason.trim().length < 5}
              onClick={() => {
                const payload = { id: selected, reason };
                setInspection(null);
                void mutation.run(
                  "qwf-inspect",
                  payload,
                  (requestId) => api.qwfInspectFn({ data: { ...payload, requestId } }),
                  (r) => {
                    setInspection(r);
                    load.reload();
                  },
                );
              }}
            >
              사유 남기고 열람
            </Button>
            {inspection?.actorId === owner && inspection.item?.id === selected && (
              <>
                <RequestCard item={inspection.item} owner={owner} disabled />
                {inspection.item.status !== "closed" && (
                  <Button
                    variant="outline"
                    disabled={mutation.pending || !data.enabled || reason.trim().length < 5}
                    onClick={() => {
                      const item = inspection.item!;
                      const payload = {
                        id: item.id,
                        action: "close" as const,
                        expectedRevision: item.revision,
                        body: "",
                        choice: null,
                        reason,
                      };
                      void mutation.run(
                        "qwf-admin-close",
                        payload,
                        (requestId) => api.qwfActionFn({ data: { ...payload, requestId } }),
                        () => {
                          setInspection(null);
                          load.reload();
                        },
                      );
                    }}
                  >
                    의뢰 마감
                  </Button>
                )}
              </>
            )}
            <SupportPager
              page={data.page}
              size={data.size}
              total={data.total}
              onPage={(p) => {
                setPage(p);
                setSelected("");
                setInspection(null);
              }}
            />
          </section>
          <section className={`${supportPanel} break-all`}>
            <h2 className="font-semibold">감사 이력</h2>
            <ol className="space-y-3 text-sm">
              {data.events.map((e) => (
                <li key={e.id}>
                  {qwfEventLabel[e.kind] ?? e.kind} · 정책 v{e.policyVersion}
                  <br />
                  대상 {e.ownerId} · 처리자 {e.actorId}
                  <br />
                  의뢰 {e.questionId ?? "없음"} · 이용권 {e.ticketId}
                  {e.reason && <p>{e.reason}</p>}
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </>
  );
}
