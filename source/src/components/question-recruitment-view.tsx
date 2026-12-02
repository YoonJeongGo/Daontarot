import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/question-recruitment.functions";
import * as old from "@/lib/question-workflows.functions";
import {
  qwrCreateSchema,
  qwrHref,
  qwrStatus,
  safeQwrReadError,
  type QwrSearch,
  type QwrPublic,
  type QwrItem,
  type QwrOptions,
  type QwrResult,
} from "@/lib/question-recruitment";
import { qwfEventLabel, type QwfItem } from "@/lib/question-workflows";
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
import { AdminBox, RequestCard } from "./question-workflows-view";
import { QuestionCounselorPreview } from "./question-connections";
const date = (s: string) => new Date(s).toLocaleString("ko-KR");
function Frame({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-6 pb-36 break-words">
        <Link to={admin ? "/admin" : "/mypage"} className="underline">
          뒤로
        </Link>
        <h1 className="text-2xl font-bold">{admin ? "질문 의뢰 관리" : "질문 의뢰"}</h1>
        <p className="text-sm">시험 이용권 · 실제 결제와 연결되지 않아요.</p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
type HubProps = {
  state: QwrSearch;
  onChange: (next: QwrSearch, replace?: boolean) => void | Promise<unknown>;
};
export function QuestionRequestHub({ state, onChange }: HubProps) {
  const { user, loading } = useAuth();
  return (
    <Frame>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <Hub
          key={user?.id ?? "public"}
          owner={user?.id ?? null}
          state={state}
          onChange={onChange}
        />
      )}
    </Frame>
  );
}
function Hub({ owner, state, onChange }: HubProps & { owner: string | null }) {
  const filters = {
    scope: state.scope,
    kind: state.kind,
    status: state.status,
    sort: state.sort,
    page: state.page,
  };
  const needsLogin = !owner && ((state.scope !== "public" && state.scope !== "all") || state.write);
  const list = useForumLoad(
    `${owner}:qwr:${JSON.stringify(filters)}`,
    !needsLogin && !state.id && !state.write,
    () => (owner ? api.qwrSignedListFn({ data: filters }) : api.qwrListFn({ data: filters })),
    true,
    safeQwrReadError,
  );
  const detail = useForumLoad(
    `${owner}:qwr:${state.id}`,
    !!state.id && !state.write,
    () =>
      owner
        ? api.qwrSignedGetFn({ data: { id: state.id! } })
        : api.qwrGetFn({ data: { id: state.id! } }),
    true,
    safeQwrReadError,
  );
  const options = useForumLoad(
    `${owner}:qwr-options`,
    !!owner,
    () => api.qwrOptionsFn(),
    true,
    safeQwrReadError,
  );
  const mutation = useSupportMutation(owner ?? "public");
  const data = list.data?.actorId === owner ? list.data : null,
    item = detail.data?.actorId === owner ? detail.data.item : null,
    choices = options.data?.actorId === owner ? options.data : null;
  const reload = () => {
    list.reload();
    detail.reload();
    options.reload();
  };
  useEffect(() => {
    if (data && data.page !== state.page) onChange({ ...state, page: data.page }, true);
  }, [data, state, onChange]);
  useEffect(() => {
    if (data && !state.id && !state.write && state.position)
      window.scrollTo({ top: state.position, behavior: "instant" });
  }, [data, state.id, state.write, state.position]);
  function privateAction(
    q: QwfItem,
    action: "accept" | "answer" | "close",
    body = "",
    choice: number | null = null,
  ) {
    const payload = { id: q.id, action, expectedRevision: q.revision, body, choice, reason: "" };
    void mutation.run(
      "private-" + q.id,
      payload,
      (requestId) => old.qwfActionFn({ data: { ...payload, requestId } }),
      reload,
    );
  }
  const switchScope = (scope: QwrSearch["scope"]) =>
    onChange({ ...state, scope, page: 1, id: undefined, write: undefined, position: 0 });
  return (
    <>
      <nav aria-label="질문 의뢰 목록" className="flex flex-wrap gap-2">
        {(
          [
            ["all", "전체"],
            ["public", "공개 모집"],
            ["mine", "내 의뢰"],
            ["participating", "참여 의뢰"],
          ] as const
        ).map(([scope, label]) => (
          <Button
            key={scope}
            variant={state.scope === scope ? "default" : "outline"}
            onClick={() => switchScope(scope)}
          >
            {label}
          </Button>
        ))}
        <Button variant="gold" onClick={() => onChange({ ...state, id: undefined, write: true })}>
          질문하기
        </Button>
      </nav>
      <SupportFeedback {...mutation} />
      {needsLogin ? (
        <Link to="/login" search={{ redirectTo: qwrHref(state) }} className="underline">
          로그인 후 이용
        </Link>
      ) : state.write && owner ? (
        <>
          <Button variant="outline" onClick={() => onChange({ ...state, write: undefined })}>
            목록으로
          </Button>
          <SupportLoadState {...options} />
          {choices && (
            <CreateRequest
              owner={owner}
              options={choices}
              onCreated={(id) => {
                reload();
                onChange({ ...state, write: undefined, id, scope: "mine", page: 1, position: 0 });
              }}
            />
          )}
        </>
      ) : state.id ? (
        <>
          <Button variant="outline" onClick={() => onChange({ ...state, id: undefined })}>
            목록으로
          </Button>
          <SupportLoadState {...detail} />
          {item?.visibility === "public" ? (
            <PublicRequest
              key={item.id}
              item={item}
              owner={owner}
              enabled={!!choices?.enabled}
              counselors={choices?.myCounselors ?? []}
              reload={reload}
              returnTo={qwrHref(state)}
            />
          ) : item && owner ? (
            <RequestCard
              item={item}
              owner={owner}
              disabled={mutation.pending || !choices?.enabled}
              onAction={privateAction}
            />
          ) : null}
        </>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                [
                  "kind",
                  "질문 유형",
                  [
                    ["all", "전체 유형"],
                    ["text", "서술형"],
                    ["choice", "선택형"],
                  ],
                ],
                [
                  "status",
                  "진행 상태",
                  [
                    ["all", "전체 상태"],
                    ["open", "진행 중"],
                    ["closed", "마감"],
                  ],
                ],
                [
                  "sort",
                  "정렬",
                  [
                    ["recent", "최신순"],
                    ["deadline", "마감 임박순"],
                    ["answers", "답변 많은순"],
                  ],
                ],
              ] as const
            ).map(([key, label, values]) => (
              <label key={key}>
                {label}
                <select
                  className={supportInput}
                  value={state[key]}
                  onChange={(e) =>
                    onChange({ ...state, [key]: e.target.value, page: 1, position: 0 })
                  }
                >
                  {values.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <Button variant="outline" onClick={reload}>
            새로고침
          </Button>
          <SupportLoadState {...list} />
          {owner && state.scope === "mine" && choices && (
            <section className={supportPanel}>
              <h2 className="font-semibold">내 이용권</h2>
              {choices.tickets.length ? (
                choices.tickets.map((t) => (
                  <p key={t.id}>
                    {t.title} v{t.version} ·{" "}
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
          )}
          {data && (
            <>
              <p role="status">{data.total}개 의뢰</p>
              {!data.items.length && <p>해당하는 의뢰가 없어요.</p>}
              {data.items.map((q) =>
                q.visibility === "private" && owner ? (
                  <RequestCard
                    key={q.id}
                    item={q}
                    owner={owner}
                    disabled={mutation.pending || !choices?.enabled}
                    onAction={privateAction}
                  />
                ) : (
                  <article
                    key={q.id}
                    className={supportPanel}
                    data-testid={`recruitment-card-${q.id}`}
                  >
                    <h2 className="font-semibold">
                      <a
                        className="underline"
                        href={qwrHref({ ...state, id: q.id, position: state.position })}
                        onClick={async (e) => {
                          e.preventDefault();
                          const position = window.scrollY;
                          await onChange({ ...state, position }, true);
                          await onChange({ ...state, id: q.id, position });
                        }}
                      >
                        {q.title}
                      </a>
                    </h2>
                    <p>
                      {qwrStatus(q)} · {q.kind === "choice" ? "선택형" : "서술형"} · {q.ownerAlias}
                    </p>
                    {q.visibility === "public" && (
                      <p>
                        참여 {q.participantCount}/{q.targetCount}명 · 답변 {q.answerCount}개
                      </p>
                    )}
                    <p className="text-sm">
                      {date(q.createdAt)} · 기한 {date(q.deadlineAt)}
                    </p>
                  </article>
                ),
              )}
              <SupportPager
                page={data.page}
                size={data.size}
                total={data.total}
                onPage={(page) => onChange({ ...state, page, position: 0 })}
              />
            </>
          )}
        </>
      )}
    </>
  );
}
export function CreateRequest({
  owner,
  options,
  onCreated,
}: {
  owner: string;
  options: QwrOptions;
  onCreated: (id: string) => void;
}) {
  const [mode, setMode] = useState<"private" | "public" | "">(""),
    [ticketId, setTicket] = useState(""),
    [counselorId, setCounselor] = useState(""),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [kind, setKind] = useState<"text" | "choice">("text"),
    [text, setText] = useState(""),
    [ack, setAck] = useState(false),
    [error, setError] = useState<string | null>(null);
  const mutation = useSupportMutation(owner),
    ticket = options.tickets.find((t) => t.id === ticketId);
  const unsaved = useUnsavedChanges(
    JSON.stringify({ mode, ticketId, counselorId, title, body, kind, text, ack }),
  );
  return (
    <form
      className={supportPanel}
      data-testid="recruitment-create"
      onSubmit={(e) => {
        e.preventDefault();
        const payload = {
          ticketId,
          title,
          body,
          kind,
          options:
            kind === "choice"
              ? text
                  .split("\n")
                  .map((x) => x.trim())
                  .filter(Boolean)
              : [],
        };
        if (
          !mode ||
          !qwrCreateSchema.safeParse({ ...payload, requestId: crypto.randomUUID() }).success ||
          !ticket ||
          ticket.scope !== mode ||
          (mode === "private" && !counselorId) ||
          (mode === "public" && !ack)
        ) {
          setError("의뢰 방식·이용권·질문을 확인해 주세요.");
          return;
        }
        setError(null);
        void mutation.run(
          "qwr-create",
          { ...payload, mode, counselorId },
          async (requestId) => {
            const result =
              mode === "public"
                ? await api.qwrCreateFn({ data: { ...payload, requestId } })
                : await old.qwfCreateFn({ data: { ...payload, counselorId, requestId } });
            if (!result.item) throw new Error("의뢰를 확인하지 못했어요.");
            return { id: result.item.id };
          },
          (r) => {
            setTitle("");
            setBody("");
            setText("");
            unsaved.clear();
            onCreated(r.id);
          },
        );
      }}
    >
      <h2 className="font-semibold">새 의뢰</h2>
      <SupportFeedback {...mutation} />
      {error && <p role="alert">{error}</p>}
      <fieldset
        disabled={mutation.pending || !options.enabled || options.kind !== "customer"}
        className="space-y-3 min-w-0"
      >
        <label className="block">
          의뢰 방식
          <select
            className={supportInput}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as typeof mode);
              setTicket("");
              setAck(false);
            }}
            required
          >
            <option value="">선택</option>
            <option value="public">공개 모집</option>
            <option value="private">지정 비공개</option>
          </select>
        </label>
        <label className="block">
          이용권
          <select
            className={supportInput}
            value={ticketId}
            onChange={(e) => setTicket(e.target.value)}
            required
          >
            <option value="">선택</option>
            {options.tickets
              .filter((t) => t.scope === mode && t.state === "available")
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} v{t.version} · {t.targetCount}명 · {t.deadlineMinutes}분
                </option>
              ))}
          </select>
        </label>
        {mode === "private" && (
          <label className="block">
            상담사
            <select
              className={supportInput}
              value={counselorId}
              onChange={(e) => setCounselor(e.target.value)}
              required
            >
              <option value="">선택</option>
              {options.counselors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.alias}
                </option>
              ))}
            </select>
          </label>
        )}
        {ticket && (
          <p className="text-sm">
            목표 {ticket.targetCount}명 · 기한 {ticket.deadlineMinutes}분 · 첫 답변에 이용권 1장을
            사용해요. 답변이 없을 때만 마감·만료 시 돌아와요.
          </p>
        )}
        <label className="block">
          질문 유형
          <select
            className={supportInput}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="text">서술형</option>
            <option value="choice">선택형</option>
          </select>
        </label>
        <label className="block">
          제목
          <input
            className={supportInput}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            required
          />
        </label>
        <label className="block">
          질문 내용
          <textarea
            className={supportInput}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            maxLength={5000}
            required
          />
        </label>
        {kind === "choice" && (
          <label className="block">
            선택지
            <textarea
              className={supportInput}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              required
            />
            <span className="text-sm">한 줄에 하나씩, 서로 다른 2~6개</span>
          </label>
        )}
        {mode === "public" ? (
          <label className="flex gap-2 items-start">
            <input
              type="checkbox"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
              required
            />
            <span>질문과 답변을 공개해요. 참여 후에는 질문을 바꿀 수 없어요.</span>
          </label>
        ) : mode === "private" ? (
          <p className="text-sm">나와 지정 상담사만 본문·답변을 볼 수 있어요.</p>
        ) : null}
        <Button type="submit" variant="gold">
          의뢰 보내기
        </Button>
      </fieldset>
      {!options.enabled && <p role="status">현재 의뢰를 접수하지 않아요.</p>}
      {options.kind !== "customer" && <p>질문 작성은 고객 계정에서 이용할 수 있어요.</p>}
    </form>
  );
}
export function PublicRequest({
  item,
  owner,
  enabled,
  counselors,
  reload,
  returnTo,
}: {
  item: QwrPublic;
  owner: string | null;
  enabled: boolean;
  counselors: { id: string; alias: string }[];
  reload: () => void;
  returnTo?: string;
}) {
  const [profile, setProfile] = useState(""),
    [answer, setAnswer] = useState(""),
    [choice, setChoice] = useState(""),
    [editing, setEditing] = useState(false),
    [editRevision, setEditRevision] = useState(item.revision),
    [title, setTitle] = useState(item.title),
    [body, setBody] = useState(item.body),
    [options, setOptions] = useState(item.options.join("\n"));
  const mutation = useSupportMutation(owner ?? "public");
  const unsaved = useUnsavedChanges(
    JSON.stringify({ answer, choice, editing, title, body, options }),
  );
  const act = (action: "join" | "answer" | "close") => {
    const payload = {
      id: item.id,
      action,
      expectedRevision: item.revision,
      counselorId: action === "join" ? profile : null,
      body: action === "answer" ? answer : "",
      choice: action === "answer" && item.kind === "choice" ? Number(choice) : null,
      reason: "",
    };
    void mutation.run(
      "qwr-" + item.id,
      payload,
      (requestId) => api.qwrActionFn({ data: { ...payload, requestId } }),
      () => {
        unsaved.clear(JSON.stringify({ answer: "", choice: "", editing, title, body, options }));
        setAnswer("");
        setChoice("");
        reload();
      },
    );
  };
  return (
    <article className={`${supportPanel} space-y-4`} data-testid={`recruitment-detail-${item.id}`}>
      <h2 className="text-xl font-bold">{item.title}</h2>
      <p>
        {item.hidden ? "공개 중단 · " : ""}
        {qwrStatus(item)} · {item.ownerAlias} · 정책 v{item.policyVersion}
      </p>
      <p>
        참여 {item.participantCount}/{item.targetCount}명 · 답변 {item.answerCount}개
      </p>
      <progress
        aria-label="답변 진행률"
        max={item.targetCount}
        value={item.answerCount}
        className="w-full"
      />
      <p className="text-sm">기한 {date(item.deadlineAt)}</p>
      <p className="whitespace-pre-wrap">{item.body}</p>
      {item.kind === "choice" && (
        <ol className="space-y-2">
          {item.options.map((o, i) => (
            <li key={i}>
              {o} · {item.choiceCounts[i] ?? 0}명 (
              {item.answerCount
                ? Math.round(((item.choiceCounts[i] ?? 0) / item.answerCount) * 100)
                : 0}
              %)
            </li>
          ))}
        </ol>
      )}
      <SupportFeedback {...mutation} />
      {item.ticketState && (
        <p>
          이용권{" "}
          {item.ticketState === "held"
            ? "답변 대기"
            : item.ticketState === "consumed"
              ? "사용 완료"
              : "사용 가능"}
        </p>
      )}
      {owner && item.canJoin && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("join");
          }}
        >
          <fieldset className="space-y-3 min-w-0" disabled={mutation.pending || !enabled}>
            <label className="block">
              참여할 상담사
              <select
                className={supportInput}
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
                required
              >
                <option value="">선택</option>
                {counselors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.alias}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm">내 상담사 프로필로 참여해요. 답변은 공개돼요.</p>
            <Button type="submit">참여 수락</Button>
          </fieldset>
        </form>
      )}
      {owner && item.canAnswer && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("answer");
          }}
        >
          <fieldset className="space-y-3 min-w-0" disabled={mutation.pending || !enabled}>
            {item.kind === "choice" && (
              <label className="block">
                답변 선택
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
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                maxLength={3000}
                rows={4}
                required={item.kind === "text"}
              />
            </label>
            <Button type="submit">답변 보내기</Button>
          </fieldset>
        </form>
      )}
      {item.isOwner && item.status !== "closed" && (
        <>
          <p className="text-sm">
            {item.answerCount
              ? "마감해도 답변과 사용 내역은 보관돼요."
              : "마감하면 이용권이 돌아와요."}
          </p>
          <Button
            variant="outline"
            disabled={mutation.pending || !enabled || item.hidden}
            onClick={() => act("close")}
          >
            의뢰 마감
          </Button>
        </>
      )}
      {item.canEdit && (
        <Button
          variant="outline"
          disabled={mutation.pending || !enabled}
          onClick={() => {
            if (!editing) {
              setTitle(item.title);
              setBody(item.body);
              setOptions(item.options.join("\n"));
              setEditRevision(item.revision);
            }
            setEditing(!editing);
          }}
        >
          {editing ? "수정 닫기" : "질문 수정"}
        </Button>
      )}
      {editing && item.canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const payload = {
              id: item.id,
              title,
              body,
              options:
                item.kind === "choice"
                  ? options
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean)
                  : [],
              expectedRevision: editRevision,
            };
            void mutation.run(
              "qwr-edit-" + item.id,
              payload,
              (requestId) => api.qwrEditFn({ data: { ...payload, requestId } }),
              () => {
                unsaved.clear(
                  JSON.stringify({ answer, choice, editing: false, title, body, options }),
                );
                setEditing(false);
                reload();
              },
            );
          }}
        >
          <fieldset disabled={mutation.pending || !enabled} className="space-y-3 min-w-0">
            <label className="block">
              수정 제목
              <input
                className={supportInput}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={120}
              />
            </label>
            <label className="block">
              수정 내용
              <textarea
                className={supportInput}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                required
                maxLength={5000}
              />
            </label>
            {item.kind === "choice" && (
              <label className="block">
                수정 선택지
                <textarea
                  className={supportInput}
                  value={options}
                  onChange={(e) => setOptions(e.target.value)}
                  required
                />
              </label>
            )}
            <Button type="submit">수정 저장</Button>
          </fieldset>
        </form>
      )}
      <section className="space-y-3">
        <h3 className="font-semibold">상담사 답변</h3>
        {!item.answers.length && <p>아직 답변이 없어요.</p>}
        {item.answers.map((a, i) => (
          <div key={i} className="rounded-lg border p-3 space-y-2">
            {a.counselor ? (
              <a href={"/counselors/" + a.counselor.id} className="underline">
                {a.counselor.name} · {a.counselor.specialty}
              </a>
            ) : (
              <p>공개되지 않은 상담사</p>
            )}
            {a.counselor && (
              <QuestionCounselorPreview counselorId={a.counselor.id} returnTo={returnTo} />
            )}
            {a.choice !== null && <p>{item.options[a.choice]}</p>}
            <p className="whitespace-pre-wrap">{a.body}</p>
            <time>{date(a.createdAt)}</time>
          </div>
        ))}
      </section>
      {!!item.events?.length && (
        <details>
          <summary>처리 이력</summary>
          <ol>
            {item.events.map((e) => (
              <li key={e.id}>
                {(
                  {
                    join: "참여 수락",
                    answer: "답변 등록",
                    edit: "질문 수정",
                    hide: "공개 중단",
                    unhide: "공개 재개",
                  } as Record<string, string>
                )[e.kind] ??
                  qwfEventLabel[e.kind] ??
                  "처리"}{" "}
                · {date(e.createdAt)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}
export function AdminQuestionRequestHub() {
  const a = useAdminAccess();
  return (
    <Frame admin>
      {a.loading ? (
        <p role="status">계정 확인 중</p>
      ) : a.isAdmin && a.userId ? (
        <>
          <RecruitmentAdmin key={a.userId} owner={a.userId} />
          <h2 className="text-xl font-bold">지정 의뢰 · 이용권</h2>
          <AdminBox key={"private-" + a.userId} owner={a.userId} />
        </>
      ) : (
        <p role="alert">접근 권한이 없어요.</p>
      )}
    </Frame>
  );
}
export function RecruitmentAdmin({ owner }: { owner: string }) {
  const [page, setPage] = useState(1),
    [name, setName] = useState(""),
    [minutes, setMinutes] = useState(""),
    [count, setCount] = useState(""),
    [reason, setReason] = useState(""),
    [selected, setSelected] = useState(""),
    [inspection, setInspection] = useState<QwrPublic | null>(null);
  const list = useForumLoad(
      `${owner}:qwr-admin:${page}`,
      true,
      () => api.qwrAdminListFn({ data: { page } }),
      true,
      safeQwrReadError,
    ),
    m = useSupportMutation(owner),
    data = list.data?.actorId === owner ? list.data : null;
  const row = data?.items.find((x) => x.id === selected);
  const reload = () => {
    list.reload();
    setInspection(null);
  };
  return (
    <section className="space-y-4">
      <SupportLoadState {...list} />
      <SupportFeedback {...m} />
      <form
        className={supportPanel}
        data-testid="recruitment-policy"
        onSubmit={(e) => {
          e.preventDefault();
          const payload = {
            title: name,
            deadlineMinutes: Number(minutes),
            targetCount: Number(count),
          };
          void m.run(
            "qwr-policy",
            payload,
            (requestId) => api.qwrPolicyFn({ data: { ...payload, requestId } }),
            () => {
              setName("");
              setMinutes("");
              setCount("");
              list.reload();
              window.dispatchEvent(new Event("daon:community-changed"));
            },
          );
        }}
      >
        <h2 className="font-semibold">공개 모집 시험 정책</h2>
        <p className="text-sm">
          활성 시험 상담사만 참여해요. 첫 답변에 이용권 1장 사용, 0답변 마감·만료만 복원해요. 일부
          답변 후에는 사용 내역이 유지돼요.
        </p>
        <fieldset disabled={m.pending} className="min-w-0 space-y-3">
          <label className="block">
            공개 정책 이름
            <input
              className={supportInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
            />
          </label>
          <label className="block">
            모집 목표(명)
            <input
              className={supportInput}
              type="number"
              min={2}
              max={10}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              required
            />
          </label>
          <label className="block">
            모집 기한(분)
            <input
              className={supportInput}
              type="number"
              min={1}
              max={10080}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              required
            />
          </label>
          <Button type="submit">공개 정책 만들기</Button>
        </fieldset>
      </form>
      {data && (
        <section className={supportPanel}>
          <h2 className="font-semibold">공개 의뢰 관리 · {data.total}건</h2>
          <label className="block">
            공개 의뢰
            <select
              className={supportInput}
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setInspection(null);
              }}
            >
              <option value="">선택</option>
              {data.items.map((r, i) => (
                <option key={r.id} value={r.id}>
                  {r.ownerAlias} · {date(r.createdAt)} · 답변 {r.answerCount}/{r.targetCount} ·{" "}
                  {r.hidden ? "공개 중단" : r.status === "closed" ? "마감" : "진행"} ·{" "}
                  {(data.page - 1) * data.size + i + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            공개 의뢰 처리 사유
            <textarea
              className={supportInput}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </label>
          <div className="flex flex-wrap gap-2 mt-3">
            <Button
              disabled={m.pending || !row || reason.trim().length < 5}
              onClick={() => {
                const payload = { id: selected, reason };
                void m.run(
                  "qwr-inspect",
                  payload,
                  (requestId) => old.qwfInspectFn({ data: { ...payload, requestId } }),
                  (r) => setInspection((r as unknown as QwrResult).item as QwrPublic),
                );
              }}
            >
              사유 남기고 열람
            </Button>
            {row &&
              (["close", row.hidden ? "unhide" : "hide"] as const).map((action) => (
                <Button
                  key={action}
                  variant="outline"
                  disabled={
                    m.pending ||
                    reason.trim().length < 5 ||
                    (action === "close" && row.status === "closed")
                  }
                  onClick={() => {
                    const payload = {
                      id: row.id,
                      action,
                      expectedRevision: row.revision,
                      counselorId: null,
                      body: "",
                      choice: null,
                      reason,
                    };
                    void m.run(
                      "qwr-admin-action",
                      payload,
                      (requestId) => api.qwrActionFn({ data: { ...payload, requestId } }),
                      reload,
                    );
                  }}
                >
                  {action === "close" ? "관리 마감" : action === "hide" ? "공개 중단" : "공개 재개"}
                </Button>
              ))}
          </div>
          <SupportPager page={data.page} size={data.size} total={data.total} onPage={setPage} />
          {inspection && (
            <PublicRequest
              item={inspection}
              owner={owner}
              enabled={false}
              counselors={[]}
              reload={reload}
            />
          )}
        </section>
      )}
    </section>
  );
}
