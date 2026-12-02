import { useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  CHAT_TRIAL_MAX_UNIT_PRICE,
  manageChatTrialOffer,
  type ManagedChatTrialOffer,
} from "@/lib/manage-chat-trial-offer";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SupportLoadState, supportPanel } from "./support-ui";

type Owner = { userId: string; counselorId: string };

export function CounselorChatTrialOffer({ userId, counselorId }: Owner) {
  const [open, setOpen] = useState(false);
  const state = useCommunityLoad(
    `chat-trial-offer:${userId}:${counselorId}`,
    open,
    () => manageChatTrialOffer(supabase, userId, counselorId),
    false,
  );
  return (
    <section className={supportPanel} aria-label="15분 채팅 시험 예약 설정">
      <Button type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        15분 채팅 시험 예약 설정
      </Button>
      {open && (
        <>
          <SupportLoadState {...state} />
          {state.data && (
            <OfferEditor
              key={`${userId}:${counselorId}:${state.data.revision}`}
              userId={userId}
              counselorId={counselorId}
              initial={state.data}
              reload={state.reload}
            />
          )}
        </>
      )}
    </section>
  );
}

function OfferEditor({
  userId,
  counselorId,
  initial,
  reload,
}: Owner & { initial: ManagedChatTrialOffer; reload: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [input, setInput] = useState(initial.price?.toString() ?? "");
  const [published, setPublished] = useState(initial.published);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const price = /^\d+$/.test(input) ? Number(input) : 0;
  const valid = Number.isSafeInteger(price) && price > 0 && price <= CHAT_TRIAL_MAX_UNIT_PRICE;
  const dirty = price !== saved.price || published !== saved.published;
  const canSave = valid && dirty && (saved.revision > 0 || published) && !failed && !busy;
  async function save() {
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await manageChatTrialOffer(supabase, userId, counselorId, {
        price,
        published,
        revision: saved.revision,
      });
      setSaved(result);
      setInput(result.price?.toString() ?? "");
      setPublished(result.published);
      setNotice(
        result.published
          ? "시험 예약 접수를 열었습니다."
          : "시험 예약 접수를 닫은 상태로 저장했습니다.",
      );
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p>회원은 지정한 시험 단가로 15분 채팅 시간을 예약합니다. 실제 결제는 진행하지 않습니다.</p>
      <label className="block">
        1인당 시험 금액 (원)
        <Input
          type="text"
          inputMode="numeric"
          value={input}
          disabled={busy || failed}
          onChange={(e) => {
            setInput(e.target.value);
            setNotice("");
          }}
        />
      </label>
      {input && !valid && (
        <p role="alert">
          1원부터 {CHAT_TRIAL_MAX_UNIT_PRICE.toLocaleString("ko-KR")}원까지의 정수를 입력해 주세요.
        </p>
      )}
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={published}
          disabled={busy || failed}
          onChange={(e) => {
            setPublished(e.target.checked);
            setNotice("");
          }}
        />
        15분 시험 예약 접수 열기
      </label>
      <Button type="submit" disabled={!canSave}>
        시험 예약 설정 저장
      </Button>
      {notice && <p role="status">{notice}</p>}
      {failed && (
        <div role="alert">
          <p>저장 결과를 확인할 수 없습니다. 최신 설정을 확인해 주세요.</p>
          <Button type="button" variant="outline" onClick={reload}>
            최신 설정 다시 불러오기
          </Button>
        </div>
      )}
    </form>
  );
}
