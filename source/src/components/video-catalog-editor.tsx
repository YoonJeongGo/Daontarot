import { useRef, useState } from "react";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportInput, supportPanel } from "./support-ui";
import { ChoiceIntroduction } from "./video-choice-entry";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { VIDEO_ASSET_KEY, type VideoManaged } from "@/lib/videos";
import * as api from "@/lib/videos.functions";

export function VideoCatalogEditor({ ownerId }: { ownerId: string }) {
  const list = useCommunityLoad(
    `video:admin:${ownerId}`,
    true,
    () => api.videoAdminListFn(),
    false,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const discardGuard = useRef<() => boolean>(() => true);
  const select = (id: string | null) => {
    if (id !== selected && discardGuard.current()) setSelected(id);
  };
  const item = list.data?.items.find((v) => v.id === selected) ?? null;
  return (
    <>
      <SupportLoadState {...list} />
      {list.data && (
        <>
          <Button variant="outline" onClick={() => select(null)}>
            새 영상
          </Button>
          <ul className="space-y-2">
            {list.data.items.map((v) => (
              <li key={v.id}>
                <Button
                  className="h-auto whitespace-normal text-left"
                  variant="outline"
                  onClick={() => select(v.id)}
                >
                  {v.title} · {v.published ? "게시 중" : "비공개"}
                </Button>
              </li>
            ))}
          </ul>
          <VideoEditor
            key={item ? `${item.id}:${item.revision}:${item.publicationRevision}` : "new"}
            ownerId={ownerId}
            item={item}
            discardGuard={discardGuard}
            onSaved={(v) => {
              setSelected(v.id);
              list.reload();
            }}
          />
          {item && <Audit videoId={item.id} ownerId={ownerId} />}
        </>
      )}
    </>
  );
}
function VideoEditor({
  ownerId,
  item,
  onSaved,
  discardGuard,
}: {
  ownerId: string;
  item: VideoManaged | null;
  onSaved: (v: VideoManaged) => void;
  discardGuard: { current: () => boolean };
}) {
  const [title, setTitle] = useState(item?.title ?? ""),
    [introduction, setIntroduction] = useState(item?.introduction ?? ""),
    [rights, setRights] = useState(item?.rightsConfirmed ?? false),
    [reason, setReason] = useState("");
  const [choiceKey, setChoiceKey] = useState(item?.choiceContentKey ?? "");
  const [reviewLatest, setReviewLatest] = useState(false);
  const options = useCommunityLoad(
    `video:choice-options:${ownerId}`,
    true,
    () => api.videoChoiceOptionsFn(),
    false,
  );
  const latest = useCommunityLoad(
    `video:admin-latest:${ownerId}:${item?.id}`,
    !!item && reviewLatest,
    () => api.videoAdminListFn(),
    false,
  );
  const latestItem = latest.data?.items.find((v) => v.id === item?.id);
  const mutation = useSupportMutation(ownerId);
  const unsaved = useUnsavedChanges(
    JSON.stringify({ title, introduction, rights, reason, choiceKey }),
  );
  discardGuard.current = () => !mutation.pending && unsaved.confirmDiscard();
  const changed =
    title !== (item?.title ?? "") ||
    introduction !== (item?.introduction ?? "") ||
    rights !== (item?.rightsConfirmed ?? false);
  const choiceChanged = choiceKey !== (item?.choiceContentKey ?? "");
  const selectedChoice = options.data?.items.find((option) => option.key === choiceKey);
  const publishedChoice = options.data?.items.find(
    (option) => option.key === item?.publishedChoiceContentKey,
  );
  const valid =
    title.trim().length > 0 && introduction.trim().length > 0 && reason.trim().length >= 5;
  const publish = (visible: boolean) => {
    if (!item) return;
    const payload = {
      id: item.id,
      publish: visible,
      revision: item.revision,
      publicationRevision: item.publicationRevision,
      reason,
    };
    void mutation.run(
      `video-publish:${item.id}`,
      payload,
      (requestId) => api.videoPublishFn({ data: { ...payload, requestId } }),
      (v) => {
        unsaved.clear();
        onSaved(v);
      },
    );
  };
  return (
    <section className={supportPanel}>
      <h2 className="text-xl font-semibold">{item ? "영상 편집" : "영상 등록"}</h2>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || choiceChanged) return;
          const payload = {
            id: item?.id ?? null,
            title,
            introduction,
            assetKey: VIDEO_ASSET_KEY,
            rightsConfirmed: rights,
            revision: item?.revision ?? 0,
            reason,
          };
          void mutation.run(
            `video-save:${item?.id ?? "new"}`,
            payload,
            (requestId) => api.videoSaveFn({ data: { ...payload, requestId } }),
            (v) => {
              unsaved.clear();
              onSaved(v);
            },
          );
        }}
      >
        <label className="block">
          제목
          <input
            className={supportInput}
            value={title}
            disabled={mutation.pending || choiceChanged}
            maxLength={80}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="block">
          소개
          <textarea
            className={supportInput}
            value={introduction}
            disabled={mutation.pending || choiceChanged}
            maxLength={1000}
            required
            onChange={(e) => setIntroduction(e.target.value)}
          />
        </label>
        <p>영상: 다온 합성 시험 영상</p>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={rights}
            disabled={mutation.pending || choiceChanged}
            onChange={(e) => setRights(e.target.checked)}
          />
          영상의 사용 권리를 확인했어요.
        </label>
        <label className="block">
          변경 사유
          <textarea
            className={supportInput}
            value={reason}
            disabled={mutation.pending}
            minLength={5}
            maxLength={500}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={!valid || mutation.pending || choiceChanged}>
          초안 저장
        </Button>
      </form>
      {item && (
        <div className="space-y-3">
          <section className="space-y-3" aria-label="선택 연결 편집">
            <h3 className="font-semibold">선택 연결</h3>
            <SupportLoadState {...options} />
            <label className="block">
              연결할 선택 이야기
              <select
                className={supportInput}
                value={choiceKey}
                disabled={mutation.pending || changed || !options.data}
                onChange={(event) => setChoiceKey(event.target.value)}
              >
                <option value="">연결 없음</option>
                {choiceKey && !selectedChoice && (
                  <option value={choiceKey}>현재 연결 · 이용 불가</option>
                )}
                {options.data?.items.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.title}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="outline"
              disabled={
                mutation.pending ||
                changed ||
                !choiceChanged ||
                reason.trim().length < 5 ||
                (!!choiceKey && !selectedChoice)
              }
              onClick={() => {
                const payload = {
                  videoId: item.id,
                  choiceContentKey: choiceKey || null,
                  revision: item.revision,
                  reason,
                };
                void mutation.run(
                  `video-choice-link:${item.id}`,
                  payload,
                  (requestId) => api.videoChoiceLinkSaveFn({ data: { ...payload, requestId } }),
                  (value) => {
                    unsaved.clear();
                    onSaved(value);
                  },
                );
              }}
            >
              연결 초안 저장
            </Button>
            {choiceChanged && (
              <p className="text-sm">선택 연결을 먼저 저장하거나 원래대로 돌려 주세요.</p>
            )}
            <p className="text-sm">
              현재 게시 연결:{" "}
              {item.publishedChoiceContentKey
                ? (publishedChoice?.title ?? "이용할 수 없는 선택 이야기")
                : "없음"}
            </p>
          </section>
          <section className={supportPanel} aria-label="초안 미리보기">
            <h3 className="font-semibold">초안 미리보기</h3>
            <p className="break-words font-semibold">{title}</p>
            <p className="whitespace-pre-wrap break-words">{introduction}</p>
            {selectedChoice ? (
              <>
                <ChoiceIntroduction
                  choice={{
                    title: selectedChoice.title,
                    introduction: selectedChoice.introduction,
                    description: selectedChoice.content.description,
                    stepCount: selectedChoice.content.steps.length,
                  }}
                />
                <p>{selectedChoice.content.steps[0].question}</p>
                <ul>
                  {selectedChoice.content.steps[0].options.map((option) => (
                    <li key={option}>{option}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{choiceKey ? "이 연결은 게시할 수 없어요." : "선택 연결 없음"}</p>
            )}
          </section>
          <p>
            {item.published ? "게시 중" : "비공개"}
            {item.published && item.revision !== item.publishedRevision ? " · 수정 초안 있음" : ""}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              disabled={
                changed ||
                choiceChanged ||
                !rights ||
                reason.trim().length < 5 ||
                mutation.pending ||
                (!!choiceKey && !selectedChoice)
              }
              onClick={() => publish(true)}
            >
              저장본 게시
            </Button>
            <Button
              variant="outline"
              disabled={
                !item.published ||
                changed ||
                choiceChanged ||
                reason.trim().length < 5 ||
                mutation.pending
              }
              onClick={() => publish(false)}
            >
              게시 중단
            </Button>
            {item.published && (
              <a className="self-center underline" href={`/videos/${item.id}`}>
                게시 영상 보기
              </a>
            )}
          </div>
          {changed && <p className="text-sm">수정 내용을 먼저 저장해 주세요.</p>}
          <Button
            variant="outline"
            disabled={mutation.pending}
            onClick={() => {
              setReviewLatest(true);
              if (reviewLatest) latest.reload();
            }}
          >
            최신 저장본 확인
          </Button>
          {reviewLatest && (
            <section className={supportPanel} aria-label="최신 저장본">
              <SupportLoadState {...latest} />
              {latestItem && (
                <>
                  <p className="break-words">{latestItem.title}</p>
                  <p className="whitespace-pre-wrap break-words">{latestItem.introduction}</p>
                  <p>
                    선택 연결:{" "}
                    {latestItem.choiceContentKey
                      ? (options.data?.items.find(
                          (option) => option.key === latestItem.choiceContentKey,
                        )?.title ?? "이용할 수 없는 선택 이야기")
                      : "없음"}
                  </p>
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => {
                      if (!unsaved.confirmDiscard()) return;
                      setTitle(latestItem.title);
                      setIntroduction(latestItem.introduction);
                      setRights(latestItem.rightsConfirmed);
                      setChoiceKey(latestItem.choiceContentKey ?? "");
                      setReason("");
                      setReviewLatest(false);
                      mutation.clear();
                      unsaved.clear(
                        JSON.stringify({
                          title: latestItem.title,
                          introduction: latestItem.introduction,
                          rights: latestItem.rightsConfirmed,
                          reason: "",
                          choiceKey: latestItem.choiceContentKey ?? "",
                        }),
                      );
                      onSaved(latestItem);
                    }}
                  >
                    최신 저장본으로 바꾸기
                  </Button>
                </>
              )}
            </section>
          )}
        </div>
      )}
      <SupportFeedback {...mutation} />
    </section>
  );
}
function Audit({ videoId, ownerId }: { videoId: string; ownerId: string }) {
  const state = useCommunityLoad(
    `video:audit:${ownerId}:${videoId}`,
    true,
    () => api.videoAuditFn({ data: { id: videoId } }),
    false,
  );
  const labels = {
    create: "등록",
    edit: "초안 수정",
    publish: "게시",
    unpublish: "게시 중단",
    link: "선택 연결",
  };
  return (
    <section className={supportPanel}>
      <h2 className="font-semibold">변경 이력</h2>
      <SupportLoadState {...state} />
      <Button variant="outline" onClick={state.reload}>
        이력 새로고침
      </Button>
      <ol className="space-y-3">
        {state.data?.items.map((row) => (
          <li key={row.id}>
            <p>
              {labels[row.action]} · {new Date(row.createdAt).toLocaleString("ko-KR")}
            </p>
            <p className="whitespace-pre-wrap break-words">{row.reason}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
