import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { setResponseHeader } from "@tanstack/react-start/server";
import * as v from "@/lib/support-validation";
import type {
  SupportSettings,
  PublicScreeningArticle,
  SupportTickets,
  SupportTicketDetail,
  SupportDocument,
  SupportDocumentDetail,
  SupportPage,
} from "@/lib/support-types";

type RpcClient = {
  rpc: (
    name: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
};
const errors: Record<string, string> = {
  SUPPORT_AUTH_REQUIRED: "로그인이 필요합니다.",
  SUPPORT_FORBIDDEN: "관리자만 처리할 수 있습니다.",
  SUPPORT_NOT_FOUND: "문의 또는 문서를 찾을 수 없거나 접근 권한이 없습니다.",
  SUPPORT_INVALID: "입력 내용과 글자 수를 확인해 주세요.",
  SUPPORT_RATE_LIMIT: "요청이 많습니다. 잠시 후 다시 시도해 주세요.",
  SUPPORT_REQUEST_CONFLICT:
    "이 요청 번호는 다른 내용으로 사용되었습니다. 내용을 확인하고 새로 시도해 주세요.",
  SUPPORT_CONFLICT: "다른 변경이 먼저 저장되었습니다. 최신 내용을 다시 불러와 확인해 주세요.",
  SUPPORT_POLICY_CONFIRM_REQUIRED: "정책 내용과 공개를 확인한 뒤 게시해 주세요.",
  SUPPORT_POLICY_VERSION_REQUIRED: "이전에 게시한 정책과 구분되는 새 버전명을 입력해 주세요.",
  SUPPORT_POLICY_ALREADY_PUBLISHED:
    "같은 종류의 정책이 게시 중입니다. 기존 정책을 수정하거나 먼저 미게시 처리해 주세요.",
  SUPPORT_READER_REQUIRED: "상담사 업무 안내를 볼 수 있는 계정이 아닙니다.",
  SUPPORT_AUDIENCE_CONFIRM_REQUIRED: "열람 대상 변경 내용을 확인해 주세요.",
};
export async function supportRpc<T>(
  client: unknown,
  name: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const result = await (client as RpcClient).rpc(name, args);
  if (result.error || result.data == null) {
    const code = result.error?.message?.match(/\bSUPPORT_[A-Z_]+\b/)?.[0] ?? "";
    throw new Error(errors[code] ?? "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return result.data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
export const getSupportSettingsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<SupportSettings> => supportRpc(await publicClient(), "support_public_settings"),
);
export const listCounselorScreeningFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.supportValidate(v.supportScreeningPageSchema, raw))
  .handler(async ({ data }): Promise<SupportPage<PublicScreeningArticle>> => {
    setResponseHeader("Cache-Control", "no-store");
    return supportRpc(await publicClient(), "support_counselor_screening", { _page: data.page });
  });
export const saveSupportSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportSettingsSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportSettings> =>
      supportRpc(context.supabase, "support_save_settings", {
        _hours: data.hours,
        _timezone: data.timezone,
        _introduction: data.introduction,
        _expected_revision: data.expectedRevision,
        _request_id: data.requestId,
      }),
  );
export const createSupportTicketFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportTicketCreateSchema, raw))
  .handler(
    ({ data, context }): Promise<{ ticketId: string; page: number }> =>
      supportRpc(context.supabase, "support_create_ticket", {
        _topic: data.topic,
        _subject: data.subject,
        _body: data.body,
        _request_id: data.requestId,
      }),
  );
export const listSupportTicketsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportTicketListSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportTickets> =>
      supportRpc(context.supabase, "support_list_tickets", {
        _admin: false,
        _status: data.status,
        _query: data.query,
        _page: data.page,
      }),
  );
export const listAdminSupportTicketsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportTicketListSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportTickets> =>
      supportRpc(context.supabase, "support_list_tickets", {
        _admin: true,
        _status: data.status,
        _query: data.query,
        _page: data.page,
      }),
  );
export const getSupportTicketFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportTicketGetSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportTicketDetail> =>
      supportRpc(context.supabase, "support_get_ticket", {
        _ticket_id: data.ticketId,
        _page: data.page,
      }),
  );
export const sendSupportMessageFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportMessageSchema, raw))
  .handler(
    ({ data, context }): Promise<{ ticketId: string; messageId: string; page: number }> =>
      supportRpc(context.supabase, "support_send_message", {
        _ticket_id: data.ticketId,
        _body: data.body,
        _request_id: data.requestId,
      }),
  );
export const setSupportTicketStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportTicketStatusSchema, raw))
  .handler(
    ({ data, context }): Promise<{ ticketId: string; status: string; revision: number }> =>
      supportRpc(context.supabase, "support_set_ticket_status", {
        _ticket_id: data.ticketId,
        _status: data.status,
        _expected_revision: data.expectedRevision,
        _request_id: data.requestId,
      }),
  );
export const listSupportDocumentsFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentListSchema, raw))
  .handler(
    async ({ data }): Promise<SupportPage<SupportDocument>> =>
      supportRpc(await publicClient(), "support_list_documents_v2", {
        _kind: data.kind,
        _query: data.query,
        _page: data.page,
        _admin: false,
        _audience: "public",
        _purpose: data.purpose ?? "all",
      }),
  );
export const getCurrentPublicPolicyFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.publicPolicyCategory.parse(raw))
  .handler(async ({ data }): Promise<{ document: SupportDocument | null }> => {
    setResponseHeader("Cache-Control", "no-store");
    return supportRpc(await publicClient(), "support_current_public_policy", { _category: data });
  });
export const listAdminSupportDocumentsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportAdminDocumentListSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportPage<SupportDocument>> =>
      supportRpc(context.supabase, "support_list_documents_v2", {
        _kind: data.kind,
        _query: data.query,
        _page: data.page,
        _admin: true,
        _audience: data.audience ?? "all",
        _purpose: data.purpose ?? "all",
      }),
  );
export const getSupportDocumentFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentGetSchema, raw))
  .handler(
    async ({ data }): Promise<SupportDocumentDetail> =>
      supportRpc(await publicClient(), "support_get_document", {
        _document_id: data.documentId,
        _admin: false,
      }),
  );
export const getAdminSupportDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentGetSchema, raw))
  .handler(
    ({ data, context }): Promise<SupportDocumentDetail> =>
      supportRpc(context.supabase, "support_get_document", {
        _document_id: data.documentId,
        _admin: true,
      }),
  );
export const saveSupportDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentSaveSchema, raw))
  .handler(
    ({ data, context }): Promise<{ documentId: string; revision: number }> =>
      supportRpc(context.supabase, "support_save_document_v2", {
        _document_id: data.documentId,
        _kind: data.kind,
        _category: data.category,
        _title: data.title,
        _body: data.body,
        _version: data.version,
        _expected_revision: data.expectedRevision,
        _request_id: data.requestId,
        _purpose: data.purpose ?? "general",
        _action: data.action ?? "none",
        _sort_order: data.sortOrder ?? 0,
      }),
  );
export const publishSupportDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentPublishSchema, raw))
  .handler(
    ({
      data,
      context,
    }): Promise<{
      documentId: string;
      published: boolean;
      revision: number;
      publicationRevision: number;
    }> =>
      supportRpc(context.supabase, "support_publish_document", {
        _document_id: data.documentId,
        _expected_revision: data.expectedRevision,
        _expected_publication_revision: data.expectedPublicationRevision,
        _publish: data.publish,
        _policy_confirmed: data.policyConfirmed,
        _request_id: data.requestId,
      }),
  );

export const listCounselorSupportDocumentsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentListSchema, raw))
  .handler(({ data, context }): Promise<SupportPage<SupportDocument>> => {
    setResponseHeader("Cache-Control", "private, no-store");
    return supportRpc(context.supabase, "support_list_documents_v2", {
      _kind: "faq",
      _query: data.query,
      _page: data.page,
      _admin: false,
      _audience: "counselor",
      _purpose: data.purpose ?? "all",
    });
  });
export const getCounselorSupportDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentGetSchema, raw))
  .handler(({ data, context }): Promise<SupportDocumentDetail> => {
    setResponseHeader("Cache-Control", "private, no-store");
    return supportRpc(context.supabase, "support_get_document_v2", {
      _document_id: data.documentId,
      _admin: false,
      _audience: "counselor",
    });
  });
export const setSupportDocumentAudienceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.supportValidate(v.supportDocumentAudienceSchema, raw))
  .handler(
    ({
      data,
      context,
    }): Promise<{
      documentId: string;
      audience: "public" | "counselor";
      publicationRevision: number;
    }> => {
      setResponseHeader("Cache-Control", "private, no-store");
      return supportRpc(context.supabase, "support_set_document_audience", {
        _document_id: data.documentId,
        _expected_revision: data.expectedRevision,
        _expected_publication_revision: data.expectedPublicationRevision,
        _expected_audience: data.expectedAudience,
        _audience: data.audience,
        _confirmed: data.confirmed,
        _reason: data.reason,
        _request_id: data.requestId,
      });
    },
  );
