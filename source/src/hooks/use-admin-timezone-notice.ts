import { useEffect, useState } from "react";
import { loadTimezoneNoticeDefault, saveTimezoneNoticeDefault } from "@/lib/admin-settings-data";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";

export function useAdminTimezoneNotice() {
  const STORAGE_KEY = "admin:timezoneNoticeOpen";
  const userId = useAuth().user?.id;
  const [open, setOpen] = useState(false);
  const [defaultOpen, setDefaultOpen] = useState<boolean | null>(null);
  const [savingDefault, setSavingDefault] = useState(false);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      // Read session-level override from localStorage first.
      let stored: string | null = null;
      if (typeof window !== "undefined") {
        try {
          stored = window.localStorage.getItem(STORAGE_KEY);
        } catch {
          // ignore storage access errors
        }
      }

      // Then load this admin's saved default from the database.
      const dbDefault = userId ? await loadTimezoneNoticeDefault(userId) : null;
      if (cancelled) return;
      setDefaultOpen(dbDefault);
      // Session override (localStorage) takes precedence; otherwise fall back
      // to the admin's saved default; otherwise collapsed.
      if (stored === "true" || stored === "false") {
        setOpen(stored === "true");
      } else if (dbDefault !== null) {
        setOpen(dbDefault);
      }
      setInitialized(true);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!initialized) return;
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, String(open));
    } catch {
      // ignore
    }
  }, [open, initialized]);

  const persistDefault = async (value: boolean, errorMessage: string) => {
    if (!userId) {
      toast.error("로그인 정보를 확인할 수 없습니다.");
      return false;
    }
    setSavingDefault(true);
    const error = await saveTimezoneNoticeDefault(userId, value);
    setSavingDefault(false);
    if (error) {
      toast.error(errorMessage);
      return false;
    }
    setDefaultOpen(value);
    return true;
  };

  const saveAsDefault = async () => {
    if (!(await persistDefault(open, "기본값 저장에 실패했습니다."))) return;
    toast.success(
      open
        ? "앞으로 시간대 안내가 기본 펼침 상태로 표시됩니다."
        : "앞으로 시간대 안내가 기본 접힘 상태로 표시됩니다.",
    );
  };

  const isDefault = defaultOpen === open;
  const isAlreadyInitialDefault = (defaultOpen ?? false) === false;

  const resetDefault = async () => {
    if (!(await persistDefault(false, "기본값 초기화에 실패했습니다."))) return;
    // Also clear the per-browser session override so this browser immediately
    // reflects the reset default instead of staying expanded from localStorage.
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    setOpen(false);
    toast.success("시간대 안내 기본값이 접힘 상태로 초기화되었습니다.");
  };

  return {
    open,
    setOpen,
    saveAsDefault,
    resetDefault,
    savingDefault,
    isDefault,
    isAlreadyInitialDefault,
  };
}
