import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

// These exact messages originate in reviewed local business-result checks/SQL. Never pass
// arbitrary Korean server text through: it may still contain private details.
const localNotices = new Set([
  AUTHENTICATION_REQUIRED_MESSAGE,
  "유효하지 않은 예약 정보예요",
  "결제 변경 결과를 확인하지 못했어요",
  "최신 예약 상태를 다시 확인해주세요",
  "변경 처리 결과를 확인하지 못했어요",
  "예약 취소 결과를 확인하지 못했어요. 예약 내역을 다시 확인해주세요.",
  "화면이 변경되어 내보내기를 중단했습니다",
  "유효한 조회 날짜를 입력해주세요",
  "종료일은 시작일 이후여야 합니다",
  "사유를 1~500자로 입력해주세요",
  "날짜와 일정 종류를 확인해주세요",
  "종료 시각은 시작 시각보다 늦어야 합니다",
  "슬롯 간격은 5~240분이어야 합니다",
  "조회 날짜를 확인해주세요",
  "저장 결과를 확인하지 못했습니다",
  "해제 결과를 확인하지 못했습니다",
  "차단 사유를 선택해주세요",
  "차단 처리 결과를 확인하지 못했습니다",
  "일정 관리 권한이 없습니다",
  "조회 기간은 366일 이내여야 합니다",
  "유효하지 않은 날짜별 일정입니다",
  "다른 상담사의 일정입니다",
  "일정이 변경됐습니다. 새로고침 후 다시 시도해주세요",
  "수정할 일정을 찾을 수 없습니다",
  "해제 사유를 입력해주세요",
  "고객 관리 권한이 없습니다",
  "본인 상담 고객만 차단할 수 있습니다",
  "유효한 사유와 내부 메모를 입력해주세요",
  "실제 예약 관계가 있는 고객만 관리할 수 있습니다",
  "차단 상태가 변경됐습니다. 새로고침 후 다시 시도해주세요",
  "차단 상태를 찾을 수 없습니다",
  "비어 있지 않은 5MB 이하 이미지를 선택해주세요",
  "파일 내용과 형식이 일치하는 PNG, JPEG, WebP 이미지만 사용할 수 있어요",
  "이미지를 읽을 수 없어요. 손상되지 않은 PNG, JPEG, WebP 파일을 선택해 주세요.",
  "움직이지 않는 사진을 선택해 주세요.",
  "사진 크기가 너무 커요. 가로·세로 8,192px 이하, 1,600만 화소 이하 사진을 선택해 주세요.",
  "사진 크기가 너무 커요. 1,600만 화소 이하 사진을 선택해 주세요.",
  "저장할 사진이 5MB를 넘어요. 더 작은 사진을 선택해 주세요.",
  "지금은 사진을 변경할 수 없어요.",
  "사진을 저장하지 못했어요. 기존 사진은 유지됩니다.",
  "사진을 처리 중이에요. 잠시 뒤 다시 선택해 주세요.",
]);

/** Translate untrusted error codes to actionable notices. `fallback` must be
 * locally authored UI text, never an error message or other server response. */
export function safeActionError(
  error: unknown,
  fallback = "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",
): string {
  const candidate =
    error && typeof error === "object"
      ? (error as { code?: unknown; status?: unknown; message?: unknown; name?: unknown })
      : {};
  const code = typeof candidate.code === "string" ? candidate.code.toUpperCase() : "";
  const message = typeof candidate.message === "string" ? candidate.message : "";
  const kind = `${code} ${message}`;
  if (localNotices.has(message)) return message;
  if (
    candidate.status === 401 ||
    /(?:^|[^A-Z])(?:PGRST30[12]|AUTH_REQUIRED|UNAUTHENTICATED|SESSION_EXPIRED|INVALID_JWT|JWT_EXPIRED)(?:$|[^A-Z])/i.test(
      kind,
    ) ||
    /JWT (?:expired|invalid)|not authenticated|로그인이 필요합니다/i.test(message)
  )
    return AUTHENTICATION_REQUIRED_MESSAGE;
  if (
    candidate.status === 403 ||
    code === "42501" ||
    /(?:FORBIDDEN|PERMISSION_DENIED|NO_PERMISSION|permission denied|not authorized|insufficient privilege)/i.test(
      kind,
    )
  )
    return "이 작업을 할 권한이 없습니다.";
  if (candidate.status === 429 || /RATE_LIMIT|TOO_MANY_REQUESTS|too many requests/i.test(kind))
    return "요청이 많습니다. 잠시 후 다시 시도해 주세요.";
  if (
    candidate.status === 409 ||
    ["23505", "40001", "40P01", "23P01"].includes(code) ||
    /CONFLICT|STALE_REVISION|ALREADY_EXISTS|INVALID_BOOKING_STATE|no longer available/i.test(kind)
  )
    return "다른 변경이 먼저 반영되었습니다. 최신 내용을 불러와 다시 시도해 주세요.";
  if (candidate.status === 404 || /NOT_FOUND|not found/i.test(kind))
    return "대상을 찾지 못했습니다. 목록을 새로 불러와 주세요.";
  if (["22001", "23514"].includes(code) || /INVALID_ARGUMENT|VALIDATION_ERROR/i.test(kind))
    return "입력 내용을 확인해 주세요.";
  if (
    candidate.name === "AbortError" ||
    /^(?:08|57P0)/.test(code) ||
    ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED"].includes(code) ||
    /failed to fetch|fetch failed|network(?:error| request failed)|load failed|timeout/i.test(
      message,
    )
  )
    return "연결하지 못했습니다. 네트워크 상태를 확인하고 다시 시도해 주세요.";
  return fallback;
}
