import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { refreshCommunity } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/forum.functions";
import { type ForumReport } from "@/lib/forum";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { ForumFrame, ForumChoices } from "./forum-ui";
import { forumDate } from "@/lib/community-dates";

export function ForumModerationPage() {
  const access = useAdminAccess();
  return (
    <ForumFrame title="커뮤니티 신고">
      <nav className="flex flex-wrap gap-4">
        <Link className="underline" to="/community">
          커뮤니티
        </Link>
        <Link className="underline" to="/community/write">
          매거진·공지 작성
        </Link>
      </nav>
      {access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : access.isAdmin && access.userId ? (
        <ForumModeration key={access.userId} ownerId={access.userId} />
      ) : (
        <p role="alert">관리자만 볼 수 있습니다.</p>
      )}
    </ForumFrame>
  );
}
function ForumModeration({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<"all" | "open" | "resolved">("all");
  const list = useServerFn(api.listForumReportsFn);
  const state = useForumLoad(`forum-reports:${ownerId}:${page}:${status}`, true, () =>
    list({ data: { page, status } }),
  );
  return (
    <>
      <ForumChoices
        label="처리 상태"
        value={status}
        options={{ all: "전체", open: "검토 전", resolved: "처리됨" }}
        onChange={(value) => {
          setStatus(value as typeof status);
          setPage(1);
        }}
      />
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <ul className="space-y-4">
            {state.data.items.map((row) => (
              <ModerationRow key={row.id} ownerId={ownerId} row={row} reload={state.reload} />
            ))}
          </ul>
          {state.data.total === 0 && <p>접수된 신고가 없습니다.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </>
  );
}
function ModerationRow({
  ownerId,
  row,
  reload,
}: {
  ownerId: string;
  row: ForumReport;
  reload: () => void;
}) {
  const [note, setNote] = useState("");
  const mutation = useSupportMutation(ownerId);
  const moderate = useServerFn(api.moderateForumFn);
  const reasons: Record<string, string> = {
    privacy: "개인정보",
    abuse: "욕설·괴롭힘",
    spam: "광고·도배",
    other: "기타",
  };
  return (
    <li className={supportPanel} data-testid="forum-report">
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold">
          {row.targetKind === "post" ? "게시글" : "댓글"} · {reasons[row.reason]}
        </h2>
        <p>
          {row.deleted ? "삭제됨" : row.hidden ? "숨김" : "공개"} ·{" "}
          {row.status === "open" ? "검토 전" : "처리됨"}
        </p>
      </div>
      <p className="whitespace-pre-wrap break-words">{row.detail}</p>
      <details>
        <summary className="cursor-pointer py-2">신고 당시 내용</summary>
        <p className="whitespace-pre-wrap break-words">{row.reportedText}</p>
      </details>
      <details>
        <summary className="cursor-pointer py-2">현재 내용</summary>
        <p className="whitespace-pre-wrap break-words">{row.targetText}</p>
      </details>
      <label className="block space-y-1">
        <span>처리 사유</span>
        <textarea
          className={supportInput}
          value={note}
          minLength={5}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {[true, false].map((hidden) => (
          <Button
            key={String(hidden)}
            variant={hidden ? "outline" : "secondary"}
            disabled={row.deleted || mutation.pending || note.trim().length < 5}
            onClick={() => {
              if (
                !window.confirm(
                  hidden ? "이 내용을 숨길까요?" : "이 내용을 공개 상태로 처리할까요?",
                )
              )
                return;
              const data = {
                reportId: row.id,
                hidden,
                note,
                revision: row.revision,
                targetRevision: row.targetRevision,
              };
              void mutation.run(
                `forum-moderate:${row.id}`,
                data,
                (requestId) => moderate({ data: { ...data, requestId } }),
                () => {
                  setNote("");
                  refreshCommunity(reload);
                },
              );
            }}
          >
            {hidden ? "숨김 처리" : row.hidden ? "복원" : "공개 유지"}
          </Button>
        ))}
      </div>
      <SupportFeedback {...mutation} />
      {row.history.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2">처리 이력</summary>
          <ul className="space-y-2">
            {row.history.map((h, i) => (
              <li key={i} className="text-sm">
                {h.action === "moderation_hide" ? "숨김" : "공개"} · {forumDate(h.createdAt)}
                <p className="whitespace-pre-wrap break-words">{h.reason}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
