import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/question-recruitment.functions";
import * as old from "@/lib/question-workflows.functions";
import { qwrHref, qwrStatus, safeQwrReadError, type QwrSearch } from "@/lib/question-recruitment";
import { type QwfItem } from "@/lib/question-workflows";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { RequestCard } from "./question-workflows-view";
import { QuestionRequestFrame } from "./question-request-frame";
import { requestDate } from "@/lib/community-dates";
import { PublicRequest } from "./question-request-detail";
import { CreateRequest } from "./question-request-create";

type HubProps = {
  state: QwrSearch;
  onChange: (next: QwrSearch, replace?: boolean) => void | Promise<unknown>;
};
export function QuestionRequestHub({ state, onChange }: HubProps) {
  const { user, loading } = useAuth();
  return (
    <QuestionRequestFrame>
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
    </QuestionRequestFrame>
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
                      {requestDate(q.createdAt)} · 기한 {requestDate(q.deadlineAt)}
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
