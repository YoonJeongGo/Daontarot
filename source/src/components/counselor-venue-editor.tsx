import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import {
  venueText,
  type VenueAction,
  type VenueScope,
  type VenueState,
} from "@/lib/counselor-venue";
import { changeManagedVenueFn, getManagedVenueFn } from "@/lib/counselor-venue.functions";
import {
  classifyCatalogManagementFailure,
  safeCatalogManagementError,
} from "@/lib/catalog-management-feedback";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

type Props = VenueScope & {
  suspended: boolean;
  onDenied: () => void;
  onState: (state: { dirty: boolean; pending: boolean }) => void;
};

export default function CounselorVenueEditor(props: Props) {
  const get = useServerFn(getManagedVenueFn);
  const initial = useCommunityLoad(
    `venue:${props.actorId}:${props.counselorId}`,
    true,
    () => get({ data: { actorId: props.actorId, counselorId: props.counselorId } }),
    false,
    false,
    safeCatalogManagementError,
  );
  const denied = ["authentication", "forbidden"].includes(
    classifyCatalogManagementFailure(initial.error),
  );
  const { onDenied } = props;
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  if (initial.loading) return <p role="status">장소 안내를 불러오는 중</p>;
  if (
    initial.error ||
    !initial.data ||
    initial.data.actorId !== props.actorId ||
    initial.data.counselorId !== props.counselorId
  )
    return (
      <CatalogFailure
        message={initial.error ?? "장소 안내를 확인할 수 없어요."}
        retry={initial.reload}
      />
    );
  return <VenueForm {...props} initial={initial.data} />;
}

function VenueForm({
  actorId,
  counselorId,
  suspended,
  onDenied,
  onState,
  initial,
}: Props & { initial: VenueState }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.draft);
  const [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [needsRead, setNeedsRead] = useState(false);
  const [status, setStatus] = useState(""),
    [error, setError] = useState("");
  const alive = useCatalogAlive();
  const get = useServerFn(getManagedVenueFn),
    change = useServerFn(changeManagedVenueFn);
  const dirty = draft !== saved.draft;
  useLayoutEffect(() => {
    onState({ dirty, pending: busy });
  }, [dirty, busy, onState]);
  useEffect(() => () => onState({ dirty: false, pending: false }), [onState]);

  async function perform(action: VenueAction | "read") {
    if (lock.current || suspended || (needsRead && action !== "read")) return;
    const scope = { actorId, counselorId };
    lock.current = true;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const next =
        action === "read"
          ? await get({ data: scope })
          : await change({
              data: {
                ...scope,
                revision: saved.revision,
                ...(action === "save" ? { action, draft } : { action }),
              },
            });
      if (!alive.current) return;
      if (next.actorId !== actorId || next.counselorId !== counselorId) {
        onDenied();
        return;
      }
      setSaved(next);
      if (action !== "read" || !dirty || draft.trim() === next.draft) setDraft(next.draft);
      setNeedsRead(false);
      setStatus(
        {
          save: "초안을 저장했어요.",
          publish: "게시했어요.",
          withdraw: "게시를 철회했어요.",
          read: "최신 상태를 확인했어요.",
        }[action],
      );
      if (action === "publish" || action === "withdraw") announceCommunityChange();
    } catch (failure) {
      if (!alive.current) return;
      const kind = classifyCatalogManagementFailure(failure);
      if (kind === "authentication" || kind === "forbidden") {
        onDenied();
        return;
      }
      if (kind === "unknown" || kind === "conflict") setNeedsRead(true);
      setError(safeCatalogManagementError(failure));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const valid = venueText.safeParse(draft).success;
  return (
    <fieldset disabled={busy || suspended} className="space-y-3 rounded-xl border p-4">
      <legend className="px-1 font-semibold">공개 방문 장소 안내</legend>
      <p className="text-sm text-muted-foreground">고객에게 공개할 장소만 입력해 주세요.</p>
      <label className="block space-y-1">
        <span>안내 초안</span>
        <input
          className={catalogFieldClass}
          value={draft}
          maxLength={200}
          disabled={needsRead}
          onChange={(e) => {
            setDraft(e.target.value);
            setStatus("");
          }}
        />
      </label>
      {!valid && <p role="alert">꺾쇠와 제어 문자 없이 200자 이내로 입력해 주세요.</p>}
      <p className="break-words text-sm">현재 게시된 안내 · {saved.published ?? "없음"}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={!dirty || !valid || needsRead}
          onClick={() => void perform("save")}
        >
          장소 초안 저장
        </Button>
        <Button
          type="button"
          variant="gold"
          disabled={dirty || needsRead || !saved.draft || saved.draft === saved.published}
          onClick={() => void perform("publish")}
        >
          장소 안내 게시
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={dirty || needsRead || saved.published === null}
          onClick={() => void perform("withdraw")}
        >
          게시 철회
        </Button>
        {needsRead && (
          <Button type="button" variant="outline" onClick={() => void perform("read")}>
            최신 상태 확인
          </Button>
        )}
      </div>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
