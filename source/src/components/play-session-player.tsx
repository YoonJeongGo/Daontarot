import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportPanel } from "./support-ui";
import { Choices, Tiles, Tower } from "./play-activities";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import type { PlayCatalogItem, PlaySession, ChoiceContent } from "@/lib/play-content";
import { newTiles, newTower, type PlayState } from "@/lib/play-engine";
import {
  playDeleteSessionFn,
  playGetSessionFn,
  playSaveFn,
  videoChoiceSaveFn,
} from "@/lib/play.functions";

export function PlayRecordSummary({ state }: { state: PlayState }) {
  return "board" in state
    ? `${state.score}점 · ${state.status === "playing" ? "진행 중" : state.status === "won" ? "2048 완성" : "종료"}`
    : "blocks" in state
      ? `${state.blocks.length - 1}층 · ${state.status === "playing" ? "진행 중" : "종료"}`
      : `${state.answers.length}/3 선택`;
}

type LinkedChoice = {
  videoId: string;
  publicationRevision: number;
  contentVersion: number;
  content: ChoiceContent;
  available: boolean;
};

export function PlaySessionPlayer({
  owner,
  item,
  record,
  linked,
  fromHome = false,
  readOnly = false,
}: {
  owner: string | null;
  item: PlayCatalogItem;
  record: PlaySession | null;
  linked?: LinkedChoice;
  fromHome?: boolean;
  readOnly?: boolean;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<PlayState>(
    () =>
      record?.state ??
      (item.engine === "2048"
        ? newTiles()
        : item.engine === "tower"
          ? newTower()
          : { answers: [] }),
  );
  const [saved, setSaved] = useState(record);
  const [origin] = useState(linked);
  const [executionId, setExecutionId] = useState(
    () => record?.videoOrigin?.executionId ?? crypto.randomUUID(),
  );
  const [reviewLatest, setReviewLatest] = useState(false);
  const mutation = useSupportMutation(owner ?? "guest");
  const remove = useSupportMutation(owner ?? "guest");
  const latest = useCommunityLoad(
    `play:latest:${owner}:${saved?.id}`,
    !!owner && !!saved && reviewLatest,
    () => playGetSessionFn({ data: { id: saved!.id, expectedActorId: owner! } }),
    false,
  );
  const guard = useUnsavedChanges(JSON.stringify(state));
  const available =
    !readOnly &&
    (!origin ||
      (!!linked?.available &&
        linked.publicationRevision === origin.publicationRevision &&
        linked.contentVersion === origin.contentVersion));
  const save = () => {
    if (!owner || !available) return;
    const payload = { id: saved?.id ?? null, key: item.key, state, revision: saved?.revision ?? 0 };
    const linkedPayload =
      origin && "answers" in state
        ? {
            ...payload,
            state,
            videoId: origin.videoId,
            videoPublicationRevision: origin.publicationRevision,
            contentVersion: origin.contentVersion,
            executionId,
          }
        : null;
    void mutation.run(
      origin ? "video-choice-save" : "play-save",
      linkedPayload ?? payload,
      (requestId) =>
        linkedPayload
          ? videoChoiceSaveFn({ data: { ...linkedPayload, requestId } })
          : playSaveFn({ data: { ...payload, requestId, expectedActorId: owner } }),
      (next) => {
        setSaved(next);
        guard.clear(JSON.stringify(next.state));
        announceCommunityChange();
        if (record?.id !== next.id)
          void navigate({
            to: "/play/$contentKey",
            params: { contentKey: item.key },
            search: {
              recordId: next.id,
              ...(next.videoOrigin ? { videoId: next.videoOrigin.videoId } : {}),
              ...(fromHome ? { from: "home" as const } : {}),
            },
            replace: true,
          });
      },
    );
  };
  const restart = () => {
    if (!guard.confirmDiscard()) return;
    const next =
      item.engine === "2048" ? newTiles() : item.engine === "tower" ? newTower() : { answers: [] };
    setState(next);
    setSaved(null);
    setExecutionId(crypto.randomUUID());
    setReviewLatest(false);
    // A new run may choose exactly the same answers after a lost save reply.
    // Only an explicit restart discards the request used to recover that save.
    mutation.clear(origin ? "video-choice-save" : "play-save");
    guard.clear(JSON.stringify(next));
    if (record)
      void navigate({
        to: "/play/$contentKey",
        params: { contentKey: item.key },
        search: origin ? { videoId: origin.videoId } : fromHome ? { from: "home" } : {},
        replace: true,
      });
  };
  return (
    <section className="space-y-5" aria-label="콘텐츠 진행">
      <div aria-busy={mutation.pending}>
        {item.engine === "2048" && "board" in state && (
          <Tiles value={state} onChange={setState} disabled={mutation.pending} />
        )}
        {item.engine === "tower" && "blocks" in state && (
          <Tower value={state} onChange={setState} disabled={mutation.pending} />
        )}
        {item.engine === "choice" && "answers" in state && (
          <Choices
            contentKey={item.key}
            content={saved?.choice?.content ?? origin?.content}
            value={state}
            onChange={setState}
            disabled={
              mutation.pending ||
              remove.pending ||
              !available ||
              (!origin && !saved && !!mutation.error)
            }
          />
        )}
      </div>
      <SupportFeedback {...mutation} />
      <SupportFeedback {...remove} />
      {!available && (
        <p role="status">
          {origin
            ? "연결 상태가 바뀌어 새 선택과 저장을 멈췄어요. 기존 기록은 유지됩니다."
            : "지금은 새 선택과 저장을 할 수 없어요. 저장한 기록은 확인하거나 삭제할 수 있어요."}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          variant="gold"
          disabled={!owner || mutation.pending || remove.pending || !available}
          onClick={save}
        >
          {mutation.pending ? "저장 중" : "기록 저장"}
        </Button>
        <Button
          variant="outline"
          disabled={mutation.pending || remove.pending || !available}
          onClick={restart}
        >
          새로 시작
        </Button>
        <Link to="/play" hash="play-records" className="self-center underline">
          내 기록
        </Link>
        {saved && (
          <>
            <Button
              variant="outline"
              disabled={mutation.pending || remove.pending}
              onClick={() => {
                setReviewLatest(true);
                if (reviewLatest) latest.reload();
              }}
            >
              최신 기록 확인
            </Button>
            <Button
              variant="outline"
              disabled={mutation.pending || remove.pending}
              onClick={() => {
                if (!window.confirm("이 기록을 삭제할까요? 선택 내용은 되돌릴 수 없어요.")) return;
                const payload = { id: saved.id, revision: saved.revision };
                void remove.run(
                  "play-delete",
                  payload,
                  (requestId) =>
                    playDeleteSessionFn({
                      data: { ...payload, requestId, expectedActorId: owner! },
                    }),
                  () => {
                    guard.clear();
                    announceCommunityChange();
                    void navigate({ to: "/play", hash: "play-records", replace: true });
                  },
                );
              }}
            >
              기록 삭제
            </Button>
          </>
        )}
      </div>
      {reviewLatest && (
        <section className={supportPanel} aria-label="최신 기록 확인">
          <SupportLoadState {...latest} />
          {latest.data &&
            latest.data.id === saved?.id &&
            latest.data.contentKey === item.key &&
            (!origin || latest.data.videoOrigin?.executionId === executionId) && (
              <>
                <p>
                  저장된 기록: <PlayRecordSummary state={latest.data.state} />
                </p>
                <Button
                  variant="outline"
                  disabled={mutation.pending || remove.pending}
                  onClick={() => {
                    const next = latest.data;
                    if (!next) return;
                    if (!guard.confirmDiscard()) return;
                    setSaved(next);
                    setState(next.state);
                    setReviewLatest(false);
                    mutation.clear();
                    guard.clear(JSON.stringify(next.state));
                  }}
                >
                  최신 기록으로 바꾸기
                </Button>
              </>
            )}
        </section>
      )}
      {!owner && (
        <p>
          로그인하면 진행 내용을 저장할 수 있어요. 이동하면 저장하지 않은 진행은 사라져요.{" "}
          <Link
            to="/login"
            search={{ redirectTo: resolveLoginRedirect(`/play/${item.key}`) ?? "/play" }}
            className="underline"
          >
            로그인
          </Link>
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        기록은 저장 버튼을 눌렀을 때 보관됩니다. 점수에 따른 보상이나 순위는 없어요.
      </p>
    </section>
  );
}
