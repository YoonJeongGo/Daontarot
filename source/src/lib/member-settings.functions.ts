import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "@/lib/member-settings.validation";
import type {
  MemberPreferences,
  WithdrawalDetail,
  WithdrawalPage,
  WithdrawalRequest,
} from "@/lib/member-settings.types";
import { socialConnectionStatus } from "@/lib/social-connection";

const messages: Record<string, string> = {
  MEMBER_AUTH_REQUIRED: "로그인이 필요합니다.",
  MEMBER_FORBIDDEN: "관리자만 처리할 수 있습니다.",
  MEMBER_NOT_FOUND: "신청을 찾을 수 없거나 접근 권한이 없습니다.",
  MEMBER_INVALID: "입력 내용과 확인 항목을 확인해 주세요.",
  MEMBER_CONFLICT: "다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요.",
  MEMBER_REQUEST_CONFLICT: "같은 요청 번호로 다른 내용을 보낼 수 없습니다.",
  MEMBER_ACTIVE_REQUEST: "이미 진행 중인 탈퇴 신청이 있습니다. 내 신청에서 상태를 확인해 주세요.",
  MEMBER_TRANSITION: "현재 신청 상태에서는 이 작업을 할 수 없습니다. 다시 불러와 확인해 주세요.",
  MEMBER_RATE_LIMIT: "오늘 신청 횟수를 초과했습니다. 진행 중인 신청이나 고객센터를 이용해 주세요.",
};
export async function memberRpc<T>(
  client: unknown,
  name: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const result = await (
    client as {
      rpc: (
        name: string,
        args?: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data == null) {
    const code = result.error?.message?.match(/\bMEMBER_[A-Z_]+\b/)?.[0] ?? "";
    throw new Error(messages[code] ?? "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return result.data as T;
}
export const getMemberPreferencesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(
    ({ context }): Promise<MemberPreferences> =>
      memberRpc(context.supabase, "member_get_preferences"),
  );
export const saveMemberPreferencesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.preferenceSchema, raw))
  .handler(({ data, context }): Promise<MemberPreferences> => {
    if (context.userId !== data.expectedActor)
      throw new Error("로그인한 계정을 다시 확인해 주세요.");
    return memberRpc(context.supabase, "member_save_preferences", {
      _booking_email: data.bookingEmail,
      _reading_email: data.readingEmail,
      _marketing_email: data.marketingEmail,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const listWithdrawalsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalListSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalPage> =>
      memberRpc(context.supabase, "member_list_withdrawals", {
        _admin: false,
        _status: data.status,
        _page: data.page,
      }),
  );
export const listAdminWithdrawalsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalListSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalPage> =>
      memberRpc(context.supabase, "member_list_withdrawals", {
        _admin: true,
        _status: data.status,
        _page: data.page,
      }),
  );
export const getWithdrawalFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalGetSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalDetail> =>
      memberRpc(context.supabase, "member_get_withdrawal", { _withdrawal_id: data.withdrawalId }),
  );
export const requestWithdrawalFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalCreateSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalRequest> =>
      memberRpc(context.supabase, "member_request_withdrawal", {
        _reason: data.reason,
        _confirmed: data.confirmed,
        _request_id: data.requestId,
      }),
  );
export const updateWithdrawalFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalUpdateSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalRequest> =>
      memberRpc(context.supabase, "member_update_withdrawal", {
        _withdrawal_id: data.withdrawalId,
        _action: data.action,
        _note: data.note,
        _expected_revision: data.expectedRevision,
        _request_id: data.requestId,
      }),
  );
export const reviewWithdrawalFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.memberValidate(v.withdrawalReviewSchema, raw))
  .handler(
    ({ data, context }): Promise<WithdrawalRequest> =>
      memberRpc(context.supabase, "member_review_withdrawal", {
        _withdrawal_id: data.withdrawalId,
        _status: data.status,
        _note: data.note,
        _expected_revision: data.expectedRevision,
        _request_id: data.requestId,
      }),
  );
export const getSocialConnectionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.auth.getUser();
    if (error || !data.user || data.user.id !== context.userId)
      throw new Error("로그인을 다시 확인해 주세요.");
    return socialConnectionStatus(data.user.identities ?? []);
  });
