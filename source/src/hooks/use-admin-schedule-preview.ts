import { useEffect, useRef, useState } from "react";
import {
  loadPreviewStatuses,
  savePreviewStatuses,
  type BookingStatus,
} from "@/lib/admin-settings-data";
import { safeActionError } from "@/lib/action-error";
import { toast } from "@/lib/toast-dedupe";

export function useAdminSchedulePreview() {
  const [blockingStatuses, setBlockingStatuses] = useState<BookingStatus[]>([
    "pending_payment",
    "confirmed",
  ]);
  const [savingBlocking, setSavingBlocking] = useState(false);

  const active = useRef(false);
  // 슬롯 점유 상태 설정 로드
  useEffect(() => {
    active.current = true;
    let current = true;
    (async () => {
      const statuses = await loadPreviewStatuses();
      if (current && statuses.length) setBlockingStatuses(statuses);
    })();
    return () => {
      current = false;
      active.current = false;
    };
  }, []);

  const toggleBlocking = (s: BookingStatus) => {
    setBlockingStatuses((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const saveBlockingStatuses = async () => {
    setSavingBlocking(true);
    const error = await savePreviewStatuses(blockingStatuses);
    if (!active.current) return;
    setSavingBlocking(false);
    if (error) {
      toast.error(safeActionError(error, "설정을 저장하지 못했습니다."));
    } else {
      toast.success("일정 미리보기 표시 설정이 저장되었습니다");
    }
  };

  return { blockingStatuses, toggleBlocking, saveBlockingStatuses, savingBlocking };
}
