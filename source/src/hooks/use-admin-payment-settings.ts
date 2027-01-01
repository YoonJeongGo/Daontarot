import { useEffect, useRef, useState } from "react";
import {
  loadPaymentSettings,
  updatePaymentSettings,
  type PaymentSettings,
} from "@/lib/admin-payment-settings-data";
import { toast } from "@/lib/toast-dedupe";

// AdminPage keys this state by account. A tab change or a booking refresh must
// leave the draft intact, even if admin access gets rechecked in the meantime.
export function useAdminPaymentSettings(enabled: boolean) {
  const [saved, setSaved] = useState<PaymentSettings | null>(null);
  const [draft, setDraft] = useState<PaymentSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    active.current = true;
    let current = true;
    const load = async () => {
      const data = await loadPaymentSettings();
      if (current && data) setSaved(data);
    };
    void load();
    return () => {
      current = false;
      active.current = false;
    };
  }, [enabled]);

  const settings = draft ?? saved;
  const save = async () => {
    if (!enabled || !settings || saving) return;
    setSaving(true);
    try {
      await updatePaymentSettings(settings);
      if (!active.current) return;
      setSaved(settings);
      // Edits made while the save was in flight are a separate draft.
      setDraft((current) => (current === settings ? null : current));
      toast.success("결제 계좌 정보가 저장되었습니다");
    } catch {
      if (active.current) toast.error("저장에 실패했어요");
    } finally {
      setSaving(false);
    }
  };

  return { settings, setSettings: setDraft, savingSettings: saving, saveSettings: save };
}
