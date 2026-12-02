import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BOOKING_PARTY_SIZES } from "@/lib/booking-price";
import {
  loadBookingOption,
  saveBookingOption,
  type ManagedBookingOption,
} from "@/lib/counselor-booking-option";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "./ui/button";

export function CounselorBookingOption({ counselorId }: { counselorId: string }) {
  const [open, setOpen] = useState(false);
  const load = useCommunityLoad(
    counselorId,
    open,
    () => loadBookingOption(supabase, counselorId),
    false,
  );
  return (
    <section aria-label="예약 옵션">
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        예약 옵션
      </Button>
      {open && load.loading && <p role="status">옵션 확인 중</p>}
      {open && load.error && (
        <button type="button" onClick={load.reload}>
          예약 옵션 다시 불러오기
        </button>
      )}
      {open && load.data && (
        <OptionForm
          key={counselorId}
          counselorId={counselorId}
          initial={load.data}
          reload={load.reload}
        />
      )}
    </section>
  );
}

function OptionForm({
  counselorId,
  initial,
  reload,
}: {
  counselorId: string;
  initial: ManagedBookingOption;
  reload: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [allowed, setAllowed] = useState(initial.partySizes);
  const [published, setPublished] = useState(initial.published);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const dirty = saved.published !== published || saved.partySizes.join() !== allowed.join();
  async function save() {
    if (!dirty || !allowed.length || busy) return;
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const actual = await saveBookingOption(supabase, counselorId, {
        revision: saved.revision,
        partySizes: allowed,
        published,
      });
      setSaved(actual);
      setAllowed(actual.partySizes);
      setPublished(actual.published);
      setMessage("예약 옵션을 저장했습니다.");
    } catch {
      setFailed(true);
      setMessage("저장 결과를 확인하지 못했습니다. 현재 설정을 다시 불러와 주세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="mt-3 space-y-3 rounded-xl border p-4">
      <legend>예약 상담 · 30분</legend>
      <fieldset className="flex flex-wrap gap-3">
        <legend>예약 가능한 인원</legend>
        {BOOKING_PARTY_SIZES.map((n) => (
          <label key={n}>
            <input
              type="checkbox"
              checked={allowed.includes(n)}
              onChange={(event) => {
                setAllowed(
                  event.target.checked
                    ? [...allowed, n].sort((a, b) => a - b)
                    : allowed.filter((value) => value !== n),
                );
                setMessage("");
              }}
            />{" "}
            {n}명
          </label>
        ))}
      </fieldset>
      <label className="block">
        <input
          type="checkbox"
          checked={published}
          onChange={(event) => {
            setPublished(event.target.checked);
            setMessage("");
          }}
        />{" "}
        예약 접수 열기
      </label>
      <Button
        type="button"
        disabled={!dirty || !allowed.length || failed}
        onClick={() => void save()}
      >
        저장
      </Button>
      {message && <p role="status">{message}</p>}
      {failed && (
        <button type="button" onClick={reload}>
          현재 설정 다시 불러오기
        </button>
      )}
    </fieldset>
  );
}
