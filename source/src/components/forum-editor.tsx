import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { announceCommunityChange, refreshCommunity } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { forumEditorReturn, forumEditorSeed } from "@/lib/forum-editor-navigation";
import * as api from "@/lib/forum.functions";
import {
  forumBoards,
  forumTopics,
  forumSpecialties,
  forumDefaultSearch,
  forumSearch,
  type ForumSearch,
  type ForumPost,
} from "@/lib/forum";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportInput, supportPanel } from "./support-ui";
import { ForumFrame, ForumSignIn, ForumChoices } from "./forum-ui";

export function ForumEditorPage({
  search,
  postId,
  onSaved,
}: {
  search?: ForumSearch;
  postId?: string;
  onSaved?: (postId: string) => void;
}) {
  const { user, loading, error } = useAuth();
  const access = useAdminAccess();
  const verifiedEditorAdmin = useRef<string | null>(null);
  const editorContainer = useRef<HTMLDivElement>(null);
  const editorFocus = useRef<HTMLElement | null>(null);
  const seed = forumEditorSeed(search);
  const privilegedNewPost = !postId && ["magazine", "notice"].includes(seed.board);
  if (!user || verifiedEditorAdmin.current !== user.id || (!access.loading && !access.isAdmin))
    verifiedEditorAdmin.current = null;
  if (user && !access.loading && access.isAdmin) verifiedEditorAdmin.current = user.id;
  const retainedAdmin = !!user && verifiedEditorAdmin.current === user.id;
  const suspended = privilegedNewPost && access.loading;
  useEffect(() => {
    const target = editorFocus.current;
    if (
      !suspended &&
      retainedAdmin &&
      document.activeElement === document.body &&
      target?.isConnected &&
      editorContainer.current?.contains(target)
    )
      target.focus();
  }, [suspended, retainedAdmin]);
  const returnSearch = search
    ? forumSearch(search)
    : { ...forumDefaultSearch, scope: "mine" as const };
  return (
    <ForumFrame title={postId ? "글 수정" : "글쓰기"}>
      <Link className="underline" to="/community" search={returnSearch}>
        {search ? "목록으로" : "내 글"}
      </Link>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : !user || error ? (
        <ForumSignIn redirectTo={forumEditorReturn(search, postId)} />
      ) : privilegedNewPost && access.loading && !retainedAdmin ? (
        <p role="status">작성 권한을 확인하고 있어요.</p>
      ) : privilegedNewPost && !retainedAdmin ? (
        <p role="alert">이 게시판에 글을 작성할 권한이 없습니다.</p>
      ) : (
        <>
          {suspended && <p role="status">작성 권한을 확인하고 있어요.</p>}
          <div
            ref={editorContainer}
            hidden={suspended}
            inert={suspended}
            onFocusCapture={(event) => {
              if (event.target instanceof HTMLElement) editorFocus.current = event.target;
            }}
          >
            <fieldset disabled={suspended} className="min-w-0">
              <ForumEditor
                key={`${user.id}:${postId ?? "new"}`}
                ownerId={user.id}
                postId={postId}
                isAdmin={access.isAdmin || (privilegedNewPost && retainedAdmin)}
                suspended={suspended}
                initialSelection={seed}
                returnSearch={returnSearch}
                onSaved={onSaved}
              />
            </fieldset>
          </div>
        </>
      )}
    </ForumFrame>
  );
}
type Draft = Pick<ForumPost, "board" | "topic" | "specialty" | "title" | "body">;
const emptyDraft: Draft = {
  board: "general",
  topic: "general",
  specialty: "all",
  title: "",
  body: "",
};
const toDraft = (post: ForumPost): Draft => ({
  board: post.board,
  topic: post.topic,
  specialty: post.specialty,
  title: post.title,
  body: post.body,
});
function ForumEditor({
  ownerId,
  postId,
  isAdmin,
  suspended,
  initialSelection,
  returnSearch,
  onSaved,
}: {
  ownerId: string;
  postId?: string;
  isAdmin: boolean;
  suspended: boolean;
  initialSelection: Pick<Draft, "board" | "topic" | "specialty">;
  returnSearch: ForumSearch;
  onSaved?: (postId: string) => void;
}) {
  const get = useServerFn(api.getOwnForumFn);
  const save = useServerFn(api.saveForumFn);
  const publish = useServerFn(api.publishForumFn);
  const [draft, setDraft] = useState<Draft>(() => ({ ...emptyDraft, ...initialSelection }));
  const { clear: clearUnsaved } = useUnsavedChanges(JSON.stringify(draft));
  const [saved, setSaved] = useState<ForumPost | null>(null);
  const [removed, setRemoved] = useState(false);
  const initialized = useRef(false);
  const mutation = useSupportMutation(ownerId);
  const state = useForumLoad(`forum-editor:${ownerId}:${postId}`, !!postId, () =>
    get({ data: { postId: postId!, page: 1 } }),
  );
  useEffect(() => {
    if (state.data && !initialized.current) {
      initialized.current = true;
      clearUnsaved(JSON.stringify(toDraft(state.data.post)));
      setSaved(state.data.post);
      setDraft(toDraft(state.data.post));
    }
  }, [state.data, clearUnsaved]);
  const dirty = !saved || JSON.stringify(draft) !== JSON.stringify(toDraft(saved));
  const allowed = !postId || (!!state.data && !state.loading && !state.error);
  const changedElsewhere = saved && state.data && saved.revision !== state.data.post.revision;
  const resetLatest = () => {
    if (state.data && (!dirty || window.confirm("작성 중인 내용을 최신 저장본으로 바꿀까요?"))) {
      clearUnsaved(JSON.stringify(toDraft(state.data.post)));
      setSaved(state.data.post);
      setDraft(toDraft(state.data.post));
      mutation.clear();
    }
  };
  const publishAction = (action: "publish" | "unpublish" | "delete") => {
    if (
      suspended ||
      !saved ||
      (action === "delete" &&
        !window.confirm("글을 삭제할까요? 공개 글과 댓글이 목록에서 사라집니다.")) ||
      (action === "publish" && !window.confirm("이 글을 공개할까요?"))
    )
      return;
    const data = { postId: saved.id, revision: saved.revision, action };
    void mutation.run(
      `forum-publication:${saved.id}`,
      data,
      (requestId) => publish({ data: { ...data, requestId } }),
      (result) => {
        if (action === "delete") {
          clearUnsaved();
          setRemoved(true);
        } else
          setSaved(
            (old) =>
              old && {
                ...old,
                revision: result.revision,
                published: action === "publish",
                publishedAt: action === "publish" ? new Date().toISOString() : null,
              },
          );
        refreshCommunity(state.reload);
      },
    );
  };
  if (removed)
    return (
      <p role="status">
        삭제했습니다.{" "}
        <Link className="underline" to="/community" search={returnSearch}>
          목록으로 돌아가기
        </Link>
      </p>
    );
  return (
    <>
      <SupportLoadState {...state} />
      <SupportFeedback {...mutation} />
      {changedElsewhere && (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <p>다른 변경이 있습니다.</p>
          <Button variant="outline" onClick={resetLatest}>
            최신 내용 불러오기
          </Button>
        </div>
      )}
      {(!postId || initialized.current) && (
        <form
          className={supportPanel}
          onSubmit={(e) => {
            e.preventDefault();
            if (suspended) return;
            const data = { ...draft, postId: saved?.id ?? null, revision: saved?.revision ?? 0 };
            void mutation.run(
              `forum-save:${saved?.id ?? "new"}`,
              data,
              (requestId) => save({ data: { ...data, requestId } }),
              (post) => {
                clearUnsaved(JSON.stringify(toDraft(post)));
                setSaved(post);
                setDraft(toDraft(post));
                initialized.current = true;
                announceCommunityChange();
                if (!postId) onSaved?.(post.id);
                else state.reload();
              },
            );
          }}
        >
          <fieldset disabled={mutation.pending} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <ForumChoices
                label="게시판"
                value={draft.board}
                options={
                  isAdmin
                    ? forumBoards
                    : {
                        general: forumBoards.general,
                        anonymous: forumBoards.anonymous,
                        review: forumBoards.review,
                      }
                }
                disabled={!!saved || mutation.pending}
                onChange={(board) =>
                  setDraft((old) => ({ ...old, board: board as Draft["board"] }))
                }
              />
              <ForumChoices
                label="주제"
                value={draft.topic}
                options={forumTopics}
                onChange={(topic) =>
                  setDraft((old) => ({ ...old, topic: topic as Draft["topic"] }))
                }
              />
              {draft.board === "review" && (
                <ForumChoices
                  label="상담 분야"
                  value={draft.specialty}
                  options={forumSpecialties}
                  onChange={(specialty) =>
                    setDraft((old) => ({ ...old, specialty: specialty as Draft["specialty"] }))
                  }
                />
              )}
            </div>
            {draft.board === "anonymous" && (
              <p className="text-sm text-muted-foreground">
                다른 이용자에게 익명으로 표시됩니다. 운영자는 신고 처리에 필요한 작성 정보를 확인할
                수 있습니다.
              </p>
            )}
            {draft.board === "review" && (
              <p className="text-sm text-muted-foreground">
                직접 겪은 이야기를 남겨주세요. 상담사 프로필의 이용후기로 등록되지는 않습니다.
              </p>
            )}
            <label className="block space-y-2">
              <span>제목</span>
              <input
                className={supportInput}
                value={draft.title}
                maxLength={160}
                required
                onChange={(e) => setDraft((old) => ({ ...old, title: e.target.value }))}
              />
            </label>
            <label className="block space-y-2">
              <span>내용</span>
              <textarea
                className={`${supportInput} min-h-64`}
                value={draft.body}
                maxLength={10000}
                required
                onChange={(e) => setDraft((old) => ({ ...old, body: e.target.value }))}
              />
            </label>
            <p className="text-sm text-muted-foreground">
              임시저장은 나만 볼 수 있어요. 다른 사람의 연락처·개인정보는 올리지 마세요.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="outline"
                disabled={mutation.pending || !allowed || !draft.title.trim() || !draft.body.trim()}
              >
                임시저장
              </Button>
              <Button
                type="button"
                disabled={mutation.pending || !allowed || dirty || !saved || saved.hidden}
                onClick={() => publishAction("publish")}
              >
                {saved?.published ? "수정본 게시" : "게시"}
              </Button>
              {saved?.published && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={mutation.pending || !allowed}
                  onClick={() => publishAction("unpublish")}
                >
                  공개 중단
                </Button>
              )}
            </div>
            {saved && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                <p className="text-sm text-muted-foreground">
                  {saved.hidden
                    ? "운영 검토로 숨겨진 글입니다."
                    : saved.published
                      ? "게시 중"
                      : "임시저장됨"}
                  {dirty ? " · 저장하지 않은 변경" : ""}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={mutation.pending || !allowed}
                  onClick={() => publishAction("delete")}
                >
                  글 삭제
                </Button>
              </div>
            )}
          </fieldset>
        </form>
      )}
    </>
  );
}
