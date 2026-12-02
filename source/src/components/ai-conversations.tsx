import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { AI_PERSONAS, type AiPersona } from "@/lib/ai-conversations";
import * as api from "@/lib/ai-conversations.functions";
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
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";
export function AiConversationsPage({
  roomId,
  onSelect,
}: {
  roomId?: string;
  onSelect: (id?: string) => void;
}) {
  const { user, loading, error, retryConnection } = useAuth();
  const loginReturn = roomId
    ? `/ai-conversations?roomId=${encodeURIComponent(roomId)}`
    : "/ai-conversations";
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-3xl space-y-5 px-4 py-6 pb-36">
        <h1 className="text-2xl font-bold">AI 대화</h1>
        <Link className="underline" to="/play">
          놀이터
        </Link>
        {loading ? (
          <p role="status">계정 확인 중</p>
        ) : error ? (
          <SupportLoadState
            loading={false}
            error={error}
            reload={retryConnection}
            loginReturn={loginReturn}
          />
        ) : user ? (
          <AiBody key={user.id} owner={user.id} roomId={roomId} onSelect={onSelect} />
        ) : (
          <Link to="/login" search={{ redirectTo: loginReturn }}>
            로그인 후 내 대화를 볼 수 있어요.
          </Link>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
function AiBody({
  owner,
  roomId,
  onSelect,
}: {
  owner: string;
  roomId?: string;
  onSelect: (id?: string) => void;
}) {
  const status = useServerFn(api.aiConversationStatusFn),
    get = useServerFn(api.aiGetRoomFn),
    list = useServerFn(api.aiListRoomsFn),
    create = useServerFn(api.aiCreateRoomFn);
  const [page, setPage] = useState(1),
    [title, setTitle] = useState(""),
    [persona, setPersona] = useState<AiPersona>("mind");
  const capability = useForumLoad("ai-capability", true, () => status(), false);
  const rooms = useForumLoad(`ai-rooms:${owner}:${page}`, !roomId, () => list({ data: { page } }));
  const detail = useForumLoad(`ai-room:${owner}:${roomId}:${page}`, !!roomId, () =>
    get({ data: { id: roomId!, page } }),
  );
  const mutation = useSupportMutation(owner),
    dirty = useUnsavedChanges(title);
  const select = (id?: string) => {
    setPage(1);
    onSelect(id);
  };
  return (
    <>
      <SupportLoadState {...capability} />
      {capability.data && !capability.data.available && (
        <p role="status">
          지금은 AI 답변을 받을 수 없어요. 저장한 대화는 확인하거나 삭제할 수 있어요.
        </p>
      )}
      {roomId ? (
        <>
          <Button variant="outline" onClick={() => select()}>
            대화 목록
          </Button>
          <SupportLoadState {...detail} />
          {detail.data && (
            <Room
              key={`${owner}:${roomId}`}
              owner={owner}
              data={detail.data}
              available={capability.data?.available ?? false}
              reload={detail.reload}
              deleted={() => select()}
              onPage={setPage}
            />
          )}
        </>
      ) : (
        <>
          <form
            className={supportPanel}
            onSubmit={(e) => {
              e.preventDefault();
              void mutation.run(
                "ai-create-room",
                { title, persona },
                (requestId) => create({ data: { title, persona, requestId } }),
                (room) => {
                  dirty.clear();
                  select(room.id);
                },
              );
            }}
          >
            <h2 className="font-semibold">새 대화방</h2>
            <SupportFeedback {...mutation} />
            <label className="block">
              <span>대화 주제</span>
              <select
                className={supportInput}
                value={persona}
                onChange={(e) => setPersona(e.target.value as AiPersona)}
              >
                {Object.entries(AI_PERSONAS).map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm text-muted-foreground">{AI_PERSONAS[persona].introduction}</p>
            <label className="block">
              <span>대화방 이름</span>
              <input
                className={supportInput}
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <Button disabled={mutation.pending || !title.trim()}>대화방 만들기</Button>
          </form>
          <SupportLoadState {...rooms} />
          {rooms.data?.items.length === 0 && <p>저장한 대화가 없어요.</p>}
          {rooms.data?.items.map((room) => (
            <article key={room.id} className={supportPanel}>
              <p className="text-sm">
                {AI_PERSONAS[room.persona].title} · 메시지 {room.messageCount}
              </p>
              <Button
                variant="link"
                onClick={() => {
                  if (dirty.confirmDiscard()) select(room.id);
                }}
              >
                {room.title}
              </Button>
            </article>
          ))}
          {rooms.data && <SupportPager {...rooms.data} onPage={setPage} />}
        </>
      )}
    </>
  );
}
function Room({
  owner,
  data,
  available,
  reload,
  deleted,
  onPage,
}: {
  owner: string;
  data: Awaited<ReturnType<typeof api.aiGetRoomFn>>;
  available: boolean;
  reload: () => void;
  deleted: () => void;
  onPage: (page: number) => void;
}) {
  const send = useServerFn(api.aiSendTurnFn),
    remove = useServerFn(api.aiDeleteRoomFn),
    end = useServerFn(api.aiEndTurnFn);
  const mutation = useSupportMutation(owner),
    [body, setBody] = useState(""),
    [confirm, setConfirm] = useState(false);
  const dirty = useUnsavedChanges(body);
  const unresolved = data.pendingRequest;
  return (
    <section className="space-y-4">
      <h2 className="text-xl font-bold break-words">{data.room.title}</h2>
      <p className="text-sm text-muted-foreground">
        AI 답변은 참고용이에요. 중요한 결정은 직접 확인해 주세요.
      </p>
      <SupportFeedback {...mutation} />
      {data.messages.length === 0 && <p>아직 메시지가 없어요.</p>}
      <ol className="space-y-3">
        {data.messages.map((message) => (
          <li key={message.seq} className={supportPanel}>
            <p className="font-semibold">{message.role === "user" ? "나" : "AI"}</p>
            <p className="whitespace-pre-wrap break-words">{message.body}</p>
            {message.role === "user" && message.status !== "completed" && (
              <p className="text-sm">
                {message.status === "running"
                  ? "응답 확인 중"
                  : message.status === "unknown"
                    ? "결과 확인 필요"
                    : message.status === "cancelled"
                      ? "요청 중단"
                      : "답변 없음"}
              </p>
            )}
          </li>
        ))}
      </ol>
      <SupportPager page={data.page} size={data.size} total={data.total} onPage={onPage} />
      {unresolved && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={reload}>
            결과 확인
          </Button>
          <Button
            variant="outline"
            disabled={mutation.pending}
            onClick={() =>
              void mutation.run(
                "ai-end-turn",
                { roomId: data.room.id, requestId: unresolved },
                () => end({ data: { roomId: data.room.id, requestId: unresolved } }),
                reload,
              )
            }
          >
            요청 중단
          </Button>
        </div>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!available || unresolved) return;
          const payload = { roomId: data.room.id, body, revision: data.room.revision };
          void mutation.run(
            "ai-send",
            payload,
            (requestId) => send({ data: { ...payload, requestId } }),
            (result) => {
              if (result.status === "completed") {
                setBody("");
                dirty.clear("");
              }
              reload();
            },
          );
        }}
      >
        <label className="block">
          <span>메시지</span>
          <textarea
            className={supportInput}
            rows={4}
            value={body}
            maxLength={2000}
            disabled={!available || mutation.pending || !!unresolved}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <Button disabled={!available || mutation.pending || !!unresolved || !body.trim()}>
          보내기
        </Button>
      </form>
      <Button variant="outline" disabled={mutation.pending} onClick={() => setConfirm(true)}>
        대화 삭제
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogTitle>대화 삭제</AlertDialogTitle>
          <AlertDialogDescription>
            이 대화방의 이름과 메시지를 지울까요? 다시 볼 수 없어요.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void mutation.run(
                  "ai-delete-room",
                  { id: data.room.id },
                  (requestId) => remove({ data: { id: data.room.id, requestId } }),
                  () => {
                    dirty.clear();
                    deleted();
                  },
                )
              }
            >
              대화 삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
