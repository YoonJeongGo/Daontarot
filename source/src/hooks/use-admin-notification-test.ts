import { useEffect, useRef, useState } from "react";
import { postAdminTestNotification } from "@/lib/admin-settings-data";
import { safeActionError } from "@/lib/action-error";
import { toast } from "@/lib/toast-dedupe";

export function useAdminNotificationTest(userId: string) {
  const [sendingTest, setSendingTest] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const sendTestNotification = async () => {
    setSendingTest(true);
    try {
      await postAdminTestNotification(userId);
      if (!active.current) return;

      toast.success("테스트 알림을 보냈어요. 우측 상단 알림 아이콘을 확인해 주세요.");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("notifications:focus-latest"));
      }
    } catch (e) {
      if (!active.current) return;
      toast.error("테스트 알림 발송 실패", {
        description: safeActionError(e, "알림을 보내지 못했습니다."),
      });
    } finally {
      setSendingTest(false);
    }
  };

  return { sendingTest, sendTestNotification };
}
