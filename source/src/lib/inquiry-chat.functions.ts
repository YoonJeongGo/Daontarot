import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./inquiry-chat";
import {
  inquiryPurposeOpenSchema,
  inquiryPurposeUpdateSchema,
  type InquiryPurpose,
} from "./inquiry-purpose";
const labels: Record<string, string> = {
  PHONE_TRIAL_DISABLED: "이 문의방의 전화 연결 시험이 비활성화되었습니다.",
  PHONE_TRIAL_PENDING: "이미 대기 중인 시험 요청이 있습니다. 상태를 다시 조회해 주세요.",
  INQUIRY_AUTH_REQUIRED: "로그인이 필요합니다.",
  INQUIRY_FORBIDDEN: "이 문의방의 참여자만 이용할 수 있습니다.",
  INQUIRY_UNAVAILABLE: "현재 이용할 수 없는 상담사 또는 문의입니다.",
  INQUIRY_BOOKING_RESTRICTED:
    "새 문의를 시작할 수 없습니다. 기존 예약 관련 문의는 고객센터에서도 도와드립니다.",
  INQUIRY_COUNSELOR_CHANGED:
    "담당 계정이 변경되어 새 문의 연결을 확인해야 합니다. 고객센터에 문의해주세요.",
  INQUIRY_RATE_LIMIT: "메시지나 요청이 많습니다. 잠시 후 다시 시도해주세요.",
  INQUIRY_REQUEST_CONFLICT: "같은 전송 번호가 다른 내용에 사용되었습니다. 입력을 확인해주세요.",
  SUPPORT_REQUEST_CONFLICT: "같은 요청 번호가 다른 내용에 사용되었습니다. 입력을 확인해주세요.",
  INQUIRY_SEND_RESTRICTED:
    "이 문의방의 메시지 전송이 제한되었습니다. 이전 대화와 예약 권리는 유지되며 고객센터를 이용할 수 있습니다.",
  INQUIRY_INVALID: "입력 내용과 길이를 확인해주세요.",
  INQUIRY_CONFLICT: "다른 변경이 먼저 저장되었습니다. 다시 불러와주세요.",
  INQUIRY_UNSEEN_SEQUENCE: "조회한 메시지까지만 읽음 처리할 수 있습니다.",
  INQUIRY_ADMIN_REQUIRED: "관리자만 신고를 검토할 수 있습니다.",
};
async function rpc<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (
    client as {
      rpc: (
        name: string,
        args: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data == null) {
    const code =
      result.error?.message?.match(
        /(?:INQUIRY_[A-Z_]+|PHONE_TRIAL_[A-Z_]+|SUPPORT_REQUEST_CONFLICT)/,
      )?.[0] ?? "";
    throw new Error(labels[code] ?? "문의 정보를 처리하지 못했습니다. 잠시 후 다시 시도해주세요.");
  }
  return result.data as T;
}
function participantResponse<T extends { actorId: string }>(
  value: unknown,
  actorId: string,
  schema: z.ZodType<T>,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data.actorId !== actorId)
    throw new Error("문의 상태를 확인하지 못했어요. 다시 불러와주세요.");
  return parsed.data;
}
const phoneRoom = z.object({ actorId: z.string().uuid(), roomId: z.string().uuid() });
const phoneInput = z.discriminatedUnion("action", [
  phoneRoom.extend({ action: z.literal("read") }).strict(),
  phoneRoom
    .extend({ action: z.enum(["request", "withdraw"]), requestId: z.string().uuid() })
    .strict(),
]);
const phoneReceipt = z.object({
  actorId: z.string().uuid(),
  roomId: z.string().uuid(),
  provider: z.literal("synthetic"),
  request: z
    .object({
      id: z.string().uuid(),
      status: z.enum(["requested", "withdrawn"]),
      requestedAt: z.string().datetime({ offset: true }),
      withdrawnAt: z.string().datetime({ offset: true }).nullable(),
    })
    .nullable(),
});
export const inquiryPhoneTrialFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => phoneInput.parse(input))
  .handler(async ({ context, data }) => {
    if (data.actorId !== context.userId) throw new Error("계정이 변경되었습니다.");
    const receipt = participantResponse(
      await rpc(context.supabase, "inquiry_phone_trial", {
        _room_id: data.roomId,
        _expected_actor_id: context.userId,
        _action: data.action,
        _request_id: data.action === "read" ? null : data.requestId,
      }),
      context.userId,
      phoneReceipt,
    );
    if (
      receipt.roomId !== data.roomId ||
      (data.action !== "read" && receipt.request?.id !== data.requestId) ||
      (data.action === "withdraw" && receipt.request?.status !== "withdrawn")
    )
      throw new Error("전화 연결 시험 상태를 확인하지 못했습니다.");
    return receipt;
  });
export const openInquiryRoomFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryOpenSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<{ actorId: string; room: v.InquiryRoom }>(context.supabase, "open_inquiry_room", {
      _counselor_id: data.counselorId,
      _booking_id: data.bookingId,
    }),
  );
export const listInquiryRoomsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryListSchema.parse(i))
  .handler(async ({ context, data }) =>
    participantResponse(
      await rpc(context.supabase, "list_inquiry_rooms", {
        _query: data.query,
        _page: data.page,
      }),
      context.userId,
      v.inquiryRoomsResponseSchema,
    ),
  );
export const openInquiryRoomWithPurposeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => inquiryPurposeOpenSchema.parse(i))
  .handler(({ context, data }) => {
    if (data.expectedActorId && context.userId !== data.expectedActorId)
      throw new Error("계정이 변경되었습니다.");
    return rpc<{
      actorId: string;
      room: v.InquiryRoom;
      purpose: InquiryPurpose | null;
      created: boolean;
      replayed?: boolean;
    }>(context.supabase, "open_inquiry_room_with_purpose", {
      _counselor_id: data.counselorId,
      _purpose: data.purpose,
      _booking_id: data.bookingId,
      _request_id: data.requestId,
    });
  });
export const updateInquiryPurposeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => inquiryPurposeUpdateSchema.parse(i))
  .handler(({ context, data }) => {
    if (data.expectedActorId && context.userId !== data.expectedActorId)
      throw new Error("계정이 변경되었습니다.");
    return rpc<{
      actorId: string;
      room: v.InquiryRoom;
      purpose: InquiryPurpose;
      replayed?: boolean;
    }>(context.supabase, "update_inquiry_purpose", {
      _room_id: data.roomId,
      _purpose: data.purpose,
      _booking_id: data.bookingId,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const listInquiryRoomsByStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryInboxSchema.parse(i))
  .handler(async ({ context, data }) =>
    participantResponse(
      await rpc(context.supabase, "list_inquiry_rooms_by_status", {
        _query: data.query,
        _status: data.status,
        _page: data.page,
      }),
      context.userId,
      v.inquiryInboxResponseSchema,
    ),
  );
export const getInquiryMessagesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryMessagesSchema.parse(i))
  .handler(async ({ context, data }) => {
    const page = participantResponse(
      await rpc(context.supabase, "get_inquiry_messages", {
        _room_id: data.roomId,
        _after_seq: data.afterSeq,
        _before_seq: data.beforeSeq,
      }),
      context.userId,
      v.inquiryPageResponseSchema,
    );
    if (page.room.id !== data.roomId) throw new Error("문의방을 다시 확인해 주세요.");
    return page;
  });
export const sendInquiryMessageFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquirySendSchema.parse(i))
  .handler(async ({ context, data }) => {
    if (data.expectedActorId && data.expectedActorId !== context.userId)
      throw new Error("계정이 변경되었습니다.");
    return participantResponse(
      await rpc(context.supabase, "send_inquiry_message", {
        _room_id: data.roomId,
        _body: data.body,
        _request_id: data.requestId,
      }),
      context.userId,
      v.inquirySendReceiptSchema,
    );
  });
export const markInquiryReadFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryReadSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<{ actorId: string; readSeq: number }>(context.supabase, "mark_inquiry_read", {
      _room_id: data.roomId,
      _through_seq: data.throughSeq,
    }),
  );
export const getInquiryRestrictionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryRoomSchema.parse(i))
  .handler(async ({ context, data }) =>
    participantResponse(
      await rpc(context.supabase, "get_inquiry_peer_restriction", { _room_id: data.roomId }),
      context.userId,
      v.inquiryRestrictionResponseSchema,
    ),
  );
export const restrictInquiryPeerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryRestrictSchema.parse(i))
  .handler(async ({ context, data }) => {
    const receipt = participantResponse(
      await rpc(context.supabase, "restrict_inquiry_peer", {
        _room_id: data.roomId,
        _restricted: data.restricted,
        _reason: data.reason,
        _revision: data.revision,
      }),
      context.userId,
      v.inquiryRestrictionReceiptSchema,
    );
    if (receipt.revision !== data.revision + 1)
      throw new Error("문의 상태를 확인하지 못했어요. 다시 불러와주세요.");
    return receipt;
  });
export const reportInquiryMessageFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryReportSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<{ actorId: string; reportId: string }>(context.supabase, "report_inquiry_message", {
      _room_id: data.roomId,
      _message_seq: data.messageSeq,
      _reason: data.reason,
      _detail: data.detail,
    }),
  );
export const listInquiryReportsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryReportsSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<v.InquiryReports>(context.supabase, "list_inquiry_reports", {
      _status: data.status,
      _page: data.page,
    }),
  );
export const getInquiryReportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryReportIdSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<v.InquiryReportDetail>(context.supabase, "get_inquiry_report", {
      _report_id: data.reportId,
    }),
  );
export const reviewInquiryReportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.inquiryReviewSchema.parse(i))
  .handler(({ context, data }) =>
    rpc<v.InquiryReportDetail>(context.supabase, "review_inquiry_report", {
      _report_id: data.reportId,
      _status: data.status,
      _revision: data.revision,
      _restrict_sender: data.restrictSender,
      _restriction_revision: data.restrictionRevision,
      _reason: data.reason,
    }),
  );
