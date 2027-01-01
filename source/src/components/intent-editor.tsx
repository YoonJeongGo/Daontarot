import { useState } from "react";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { announceCommunityChange } from "@/lib/use-community-load";
import * as api from "@/lib/intents.functions";
import { type IntentKind, type IntentPost } from "@/lib/intents";
import { Button } from "./ui/button";
import { SupportFeedback, supportInput, supportPanel } from "./support-ui";
import { IntentTopic } from "./intent-ui";

export function IntentEditor({
  kind,
  owner,
  post,
  saved,
}: {
  kind: IntentKind;
  owner: string;
  post?: IntentPost;
  saved: (id: string) => void;
}) {
  const [title, setTitle] = useState(post?.title ?? ""),
    [body, setBody] = useState(post?.body ?? ""),
    [topic, setTopic] = useState<IntentPost["topic"]>(post?.topic ?? "life"),
    [visibility, setVisibility] = useState<"public" | "private">(
      post?.visibility ?? (kind === "wish" ? "private" : "public"),
    ),
    [date, setDate] = useState(post?.targetDate ?? ""),
    [revision, setRevision] = useState(post?.revision ?? 0);
  const mutation = useSupportMutation(owner);
  const input = {
    id: post?.id ?? null,
    kind,
    title,
    body,
    topic,
    visibility,
    targetDate: kind === "prediction" ? date : null,
    revision,
  };
  const dirty = useUnsavedChanges(JSON.stringify(input));
  const changedElsewhere = !!post && post.revision !== revision;
  if (post?.contentLocked) return <p>게시한 내용은 바꿀 수 없어요. 새 글로 작성해 주세요.</p>;
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        if (changedElsewhere) return;
        void mutation.run(
          "intent-save",
          input,
          (requestId) => api.intentSaveFn({ data: { ...input, requestId } }),
          (result) => {
            dirty.clear();
            announceCommunityChange();
            saved(result.id);
          },
        );
      }}
    >
      <SupportFeedback {...mutation} />
      {changedElsewhere && (
        <div role="status" className="space-y-2">
          <p>다른 변경이 있어요. 입력 내용은 유지했어요.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!post || !dirty.confirmDiscard()) return;
              setTitle(post.title);
              setBody(post.body);
              setTopic(post.topic);
              setVisibility(post.visibility);
              setDate(post.targetDate ?? "");
              setRevision(post.revision);
              dirty.clear(
                JSON.stringify({
                  id: post.id,
                  kind,
                  title: post.title,
                  body: post.body,
                  topic: post.topic,
                  visibility: post.visibility,
                  targetDate: post.targetDate,
                  revision: post.revision,
                }),
              );
            }}
          >
            최신 내용 불러오기
          </Button>
        </div>
      )}
      <label className="block space-y-1">
        <span>제목</span>
        <input
          required
          maxLength={160}
          className={supportInput}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <IntentTopic value={topic} onChange={(v) => setTopic(v as IntentPost["topic"])} />
      {kind === "prediction" ? (
        <label className="block space-y-1">
          <span>대상 날짜</span>
          <input
            type="date"
            required
            className={supportInput}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      ) : (
        <label className="block space-y-1">
          <span>공개 범위</span>
          <select
            className={supportInput}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as "public" | "private")}
          >
            <option value="private">나만 보기</option>
            <option value="public">모두 보기</option>
          </select>
        </label>
      )}
      <label className="block space-y-1">
        <span>내용</span>
        <textarea
          required
          maxLength={5000}
          rows={8}
          className={supportInput}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <Button
        type="submit"
        variant="gold"
        disabled={mutation.pending || changedElsewhere || !title.trim() || !body.trim()}
      >
        초안 저장
      </Button>
    </form>
  );
}
