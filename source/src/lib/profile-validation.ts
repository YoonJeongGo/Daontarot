// 클라이언트/서버 양쪽에서 동일하게 사용하는 프로필 검증 규칙.
// 어떤 한쪽에서만 규칙이 바뀌면 검증이 어긋나므로 반드시 이 파일을 통해 변경합니다.

export function validateProfileName(value: unknown): string | null {
  if (typeof value !== "string") return "이름을 입력해주세요";
  const trimmed = value.trim();
  if (!trimmed) return "이름을 입력해주세요";
  if (trimmed.length > 30) return "이름은 30자 이내로 입력해주세요";
  return null;
}

export function validateProfilePhone(value: unknown): string | null {
  if (typeof value !== "string") return "연락처를 입력해주세요";
  const trimmed = value.trim();
  if (!trimmed) return "연락처를 입력해주세요";
  if (!/^[0-9-]+$/.test(trimmed)) return "숫자와 하이픈(-)만 입력할 수 있어요";
  const digits = trimmed.replace(/-/g, "");
  if (digits.length < 9 || digits.length > 11) {
    return "숫자 9~11자리로 입력해주세요 (예: 010-1234-5678)";
  }
  return null;
}

export type ProfileInput = { displayName: string; phone: string };

export function parseProfileInput(input: unknown): {
  displayName: string;
  phone: string;
} {
  const obj = (input ?? {}) as Partial<ProfileInput>;
  const displayName = typeof obj.displayName === "string" ? obj.displayName.trim() : "";
  const phone = typeof obj.phone === "string" ? obj.phone.trim() : "";
  const nameErr = validateProfileName(displayName);
  if (nameErr) throw new Error(nameErr);
  const phoneErr = validateProfilePhone(phone);
  if (phoneErr) throw new Error(phoneErr);
  return { displayName, phone };
}
