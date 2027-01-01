import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { safeActionError } from "@/lib/action-error";
import { readCheckoutProfile } from "@/lib/checkout-data";
import { saveProfileFn } from "@/lib/profile.functions";
import { validateProfileName, validateProfilePhone } from "@/lib/profile-validation";
import { toast } from "@/lib/toast-dedupe";

// The checkout is keyed by account and booking. Keep its contact draft across
// token refreshes, and ignore responses after the owner changes.
export function useCheckoutProfile(userId: string | undefined) {
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const callSaveProfile = useServerFn(saveProfileFn);
  const active = useRef(false);
  // 사용자 프로필(이름·연락처) 로드 — 결제 단계에서 미입력 시 입력받아 저장합니다.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    active.current = true;
    (async () => {
      const { data } = await readCheckoutProfile(userId);
      if (cancelled) return;
      setDisplayName(data?.display_name ?? "");
      setPhone(data?.phone ?? "");
      setProfileLoaded(true);
    })();
    return () => {
      cancelled = true;
      active.current = false;
    };
  }, [userId]);

  function validatedContact() {
    const trimmedName = displayName.trim();
    const trimmedPhone = phone.trim();
    const nErr = validateProfileName(trimmedName);
    const pErr = validateProfilePhone(trimmedPhone);
    setNameError(nErr);
    setPhoneError(pErr);
    if (nErr || pErr) {
      toast.error(nErr ?? pErr ?? "입력을 확인해주세요");
      return null;
    }
    return { displayName: trimmedName, phone: trimmedPhone };
  }

  async function persist(contact: { displayName: string; phone: string }, failureMessage: string) {
    try {
      await callSaveProfile({ data: contact });
      return active.current;
    } catch (err) {
      if (active.current) toast.error(safeActionError(err, failureMessage));
      return false;
    }
  }

  async function saveProfile() {
    if (!userId) return;
    const contact = validatedContact();
    if (!contact) return;
    setProfileSaving(true);
    const saved = await persist(contact, "프로필 저장에 실패했어요");
    if (!active.current) return;
    setProfileSaving(false);
    if (saved) {
      toast.success("프로필이 저장되었습니다");
      return contact.displayName;
    }
  }

  return {
    validatedContact,
    verifyForReport: (contact: { displayName: string; phone: string }) =>
      persist(contact, "내 정보를 확인하지 못했어요. 입력 내용을 확인해 주세요."),
    form: {
      displayName,
      phone,
      profileSaving,
      profileLoaded,
      nameError,
      phoneError,
      saveProfile,
      onNameChange: (value: string) => {
        setDisplayName(value);
        if (nameError) setNameError(null);
      },
      onPhoneChange: (value: string) => {
        setPhone(value.replace(/[^0-9-]/g, ""));
        if (phoneError) setPhoneError(null);
      },
      onNameBlur: () => setNameError(validateProfileName(displayName)),
      onPhoneBlur: () => setPhoneError(validateProfilePhone(phone)),
    },
  };
}
