import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";
import * as v from "@/lib/onboarding.validation";
import type {
  OnboardingDetail,
  OnboardingConsentList,
  OnboardingPage,
  OnboardingSaveReceipt,
  OnboardingSummary,
} from "@/lib/onboarding.types";
const messages: Record<string, string> = {
  ONBOARDING_AUTH_REQUIRED: "로그인이 필요합니다.",
  ONBOARDING_FORBIDDEN: "관리자만 심사할 수 있습니다.",
  ONBOARDING_NOT_FOUND: "신청서를 찾을 수 없거나 접근 권한이 없습니다.",
  ONBOARDING_INVALID: "입력 형식과 글자 수를 확인해 주세요.",
  ONBOARDING_INCOMPLETE:
    "공개 이름·제목·소개와 담당자 이름, 이메일 또는 전화번호를 입력한 뒤 저장해 주세요.",
  ONBOARDING_CONFIRM_REQUIRED: "제출 또는 프로필 연결 확인 항목에 동의해 주세요.",
  ONBOARDING_REQUEST_CONFLICT: "같은 요청 번호로 다른 내용을 저장할 수 없습니다.",
  ONBOARDING_CONFLICT: "다른 변경이 먼저 저장되었습니다. 최신 신청서를 다시 불러와 확인해 주세요.",
  ONBOARDING_CONSENT_CHANGED:
    "게시 약관이나 이전 선택이 바뀌었습니다. 최신 내용을 다시 불러와 확인해 주세요.",
  ONBOARDING_TRANSITION:
    "현재 상태에서는 이 작업을 할 수 없습니다. 최신 신청 상태를 확인해 주세요.",
  ONBOARDING_ALREADY_COUNSELOR:
    "이미 연결된 상담사 프로필이 있습니다. 기존 상담사 관리 화면을 이용해 주세요.",
  ONBOARDING_RATE_LIMIT:
    "오늘 제출 횟수를 초과했습니다. 고객센터에 문의하거나 나중에 다시 시도해 주세요.",
  ONBOARDING_UNSUPPORTED_SERVICE: "현재 입점 신청은 타로·예약 상담만 지원합니다.",
};
function checkApplicantSession(expectedActorId: string | undefined, userId: string) {
  if (expectedActorId !== undefined && expectedActorId !== userId)
    throw new Error(AUTHENTICATION_REQUIRED_MESSAGE);
}
async function rpc<T>(client: unknown, name: string, args?: Record<string, unknown>): Promise<T> {
  const result = await (
    client as {
      rpc: (
        name: string,
        args?: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data == null) {
    const code = result.error?.message?.match(/\bONBOARDING_[A-Z_]+\b/)?.[0] ?? "";
    throw new Error(messages[code] ?? "신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return result.data as T;
}
export const getOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingGetSchema, raw))
  .handler(({ data, context }): Promise<OnboardingDetail> => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_get_application", {
      _application_id: data.applicationId ?? null,
    });
  });
export const getPublishedOnboardingTermsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<OnboardingConsentList> => {
    setResponseHeader("Cache-Control", "no-store");
    const { publicSupabase } = await import("@/server/public-supabase");
    return rpc(publicSupabase(), "onboarding_public_consent_terms");
  },
);
export const getMyOnboardingConsentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingConsentReadSchema, raw))
  .handler(({ data, context }): Promise<OnboardingConsentList> => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_my_consent", {
      _application_id: data.applicationId,
      _expected_actor_id: data.expectedActorId,
    });
  });
export const chooseOnboardingConsentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingConsentChoiceSchema, raw))
  .handler(({ data, context }): Promise<{ eventId: string }> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_choose_consent", {
      _application_id: data.applicationId,
      _expected_actor_id: data.expectedActorId,
      _purpose: data.purpose,
      _document_id: data.documentId,
      _document_revision: data.revision,
      _decision: data.decision,
      _previous_id: data.previousId,
      _request_id: data.requestId,
    });
  });
export const saveOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingSaveSchema, raw))
  .handler(async ({ data, context }): Promise<OnboardingSaveReceipt> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    const receipt = await rpc<OnboardingSaveReceipt>(context.supabase, "onboarding_save_draft", {
      _draft: data.draft,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
    // A legacy request/receipt may lack this key. A new explicit answer must
    // be acknowledged as stored, including false and an intentional clear.
    if (
      receipt.revision !== data.expectedRevision + 1 ||
      (receipt.hasConsultationOffice != null &&
        typeof receipt.hasConsultationOffice !== "boolean") ||
      (data.draft.hasConsultationOffice !== undefined &&
        receipt.hasConsultationOffice !== data.draft.hasConsultationOffice)
    ) {
      throw new Error("저장 결과를 확인하지 못했어요. 최신 신청서를 불러와 확인해 주세요.");
    }
    return receipt;
  });
export const submitOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingSubmitSchema, raw))
  .handler(({ data, context }): Promise<OnboardingSummary> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_submit", {
      _application_id: data.applicationId,
      _expected_revision: data.expectedRevision,
      _confirmed: data.confirmed,
      _request_id: data.requestId,
    });
  });
export const withdrawOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingWithdrawSchema, raw))
  .handler(({ data, context }): Promise<OnboardingSummary> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_withdraw", {
      _application_id: data.applicationId,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const listOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingListSchema, raw))
  .handler(
    ({ data, context }): Promise<OnboardingPage> =>
      rpc(context.supabase, "onboarding_admin_list", {
        _status: data.status,
        _query: data.query,
        _page: data.page,
      }),
  );
export const reviewOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingReviewSchema, raw))
  .handler(({ data, context }): Promise<OnboardingSummary> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_review", {
      _application_id: data.applicationId,
      _status: data.status,
      _note: data.note,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const approveOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.onboardingValidate(v.onboardingApproveSchema, raw))
  .handler(({ data, context }): Promise<OnboardingSummary> => {
    checkApplicantSession(data.expectedActorId, context.userId);
    return rpc(context.supabase, "onboarding_approve", {
      _application_id: data.applicationId,
      _expected_revision: data.expectedRevision,
      _price_30min: data.price30min,
      _confirmed_profile: data.confirmedProfile,
      _note: data.note,
      _request_id: data.requestId,
    });
  });
