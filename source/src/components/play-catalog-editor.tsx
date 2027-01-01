import { useState } from "react";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportInput, supportPanel } from "./support-ui";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import type { PlayCatalogItem } from "@/lib/play-content";
import { playAdminCatalogFn, playCatalogSaveFn } from "@/lib/play.functions";

export function PlayCatalogEditor({ owner, suspended }: { owner: string; suspended: boolean }) {
  const catalog = useCommunityLoad(
    `play:admin:${owner}`,
    true,
    () => playAdminCatalogFn(),
    false,
    true,
  );
  return (
    <>
      <p>
        제공 여부와 목록 노출을 각각 관리할 수 있어요. 이용할 수 없는 콘텐츠는 공개할 수 없습니다.
      </p>
      <SupportLoadState {...catalog} />
      {catalog.data?.items.map((item) => (
        <CatalogRow
          key={`${item.key}:${item.revision}`}
          item={item}
          owner={owner}
          suspended={suspended}
          reload={catalog.reload}
        />
      ))}
    </>
  );
}
function CatalogRow({
  item,
  owner,
  suspended,
  reload,
}: {
  item: PlayCatalogItem;
  owner: string;
  suspended: boolean;
  reload: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [intro, setIntro] = useState(item.introduction);
  const [enabled, setEnabled] = useState(item.enabled ?? false);
  const [visible, setVisible] = useState(item.visible ?? false);
  const [sort, setSort] = useState(item.sortOrder);
  const [reason, setReason] = useState("");
  const mutation = useSupportMutation(owner);
  const guard = useUnsavedChanges(JSON.stringify({ title, intro, enabled, visible, sort, reason }));
  const ready = item.availability === "ready";
  const availability: Record<string, string> = {
    ready: "이용 가능",
    not_implemented: "이용 경로 준비 필요",
    provider_unconfigured: "연결 준비 중",
    rights_missing: "영상 사용 권한 확인 필요",
    policy_required: "참여 기준 확인 필요",
  };
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        if (suspended) return;
        const payload = {
          key: item.key,
          title,
          introduction: intro,
          enabled,
          visible,
          sortOrder: sort,
          revision: item.revision!,
          reason,
        };
        void mutation.run(
          "play-catalog",
          payload,
          (requestId) => playCatalogSaveFn({ data: { ...payload, requestId } }),
          () => {
            guard.clear();
            reload();
            announceCommunityChange();
          },
        );
      }}
    >
      <h2 className="font-bold">{item.title}</h2>
      <p>{availability[item.availability ?? ""] ?? "확인 필요"}</p>
      <label className="block">
        이름
        <input
          className={supportInput}
          value={title}
          maxLength={40}
          required
          disabled={mutation.pending}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="block">
        소개
        <textarea
          className={supportInput}
          value={intro}
          maxLength={180}
          required
          disabled={mutation.pending}
          onChange={(e) => setIntro(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-4">
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!ready || mutation.pending}
            onChange={(e) => {
              setEnabled(e.target.checked);
              if (!e.target.checked) setVisible(false);
            }}
          />
          제공하기
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={visible}
            disabled={!ready || !enabled || mutation.pending}
            onChange={(e) => setVisible(e.target.checked)}
          />
          목록에 표시
        </label>
      </div>
      <label className="block">
        표시 순서
        <input
          type="number"
          className={supportInput}
          min={0}
          max={100}
          required
          value={sort}
          disabled={mutation.pending}
          onChange={(e) => setSort(Number(e.target.value))}
        />
      </label>
      <label className="block">
        변경 사유
        <textarea
          className={supportInput}
          minLength={5}
          maxLength={500}
          required
          value={reason}
          disabled={mutation.pending}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <Button variant="gold" type="submit" disabled={mutation.pending}>
        설정 저장
      </Button>
    </form>
  );
}
