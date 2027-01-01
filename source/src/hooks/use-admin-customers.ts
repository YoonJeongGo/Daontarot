import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadCustomerRecords,
  subscribeCustomerBookings,
  updateBookingContact,
} from "@/lib/admin-customer-data";
import type { CustomerRecords } from "@/lib/admin-customer-directory";
import { safeActionError } from "@/lib/action-error";
import { validateProfilePhone } from "@/lib/profile-validation";
import { toast } from "@/lib/toast-dedupe";

export function useAdminCustomers(enabled: boolean) {
  const [records, setRecords] = useState<CustomerRecords>({ bookings: [], profiles: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  const latestRequest = useRef(0);

  // 실시간 변경, 저장 후 갱신, 수동 새로고침이 겹치면 마지막 조회 결과만 반영한다.
  const load = useCallback(async () => {
    if (!active.current) return;
    const request = ++latestRequest.current;
    setLoading(true);
    try {
      const data = await loadCustomerRecords();
      if (request !== latestRequest.current) return;
      setError(null);
      setRecords(data);
    } catch (err) {
      if (request === latestRequest.current) {
        setError(safeActionError(err, "고객 정보를 불러오지 못했습니다."));
      }
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    active.current = true;
    void load();
    const unsubscribe = subscribeCustomerBookings(() => void load());
    return () => {
      active.current = false;
      latestRequest.current += 1;
      unsubscribe();
    };
  }, [enabled, load]);

  const saveContact = async (bookingId: string, phone: string) => {
    if (!active.current || saving) return false;
    const validationError = validateProfilePhone(phone);
    if (validationError) {
      toast.error(validationError);
      return false;
    }
    setSaving(true);
    try {
      await updateBookingContact(bookingId, phone);
      if (!active.current) return false;
      toast.success("연락처를 저장했어요");
      void load();
      return true;
    } catch (err) {
      if (active.current) toast.error(safeActionError(err, "연락처를 저장하지 못했습니다."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  return { records, error, loading, load, saving, saveContact };
}
