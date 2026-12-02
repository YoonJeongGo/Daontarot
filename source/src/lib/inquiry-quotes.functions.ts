import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const uuid = z.string().uuid();
const room = z.object({ roomId: uuid, actorId: uuid }).strict();
const decision = z.enum(["accepted", "declined", "withdrawn"]);
const status = z.enum(["offered", ...decision.options]);
const quote = z.object({
  id: uuid,
  title: z.string(),
  scope: z.string(),
  amount: z.number().int().positive(),
  includesRitual: z.boolean(),
  status,
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  requestedAt: z.string().nullable(),
});
export type InquiryQuote = z.infer<typeof quote>;
export type QuoteDecision = z.infer<typeof decision>;
const counselorRooms = z.object({
  actorId: uuid,
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  items: z.array(z.object({ roomId: uuid, title: z.string(), status, createdAt: z.string() })),
});
const receipt = z.object({ actorId: uuid, id: uuid, status });
const list = z.object({
  actorId: uuid,
  items: z.array(quote),
  total: z.number().int().nonnegative(),
});
const input = room.extend({
  requestId: uuid,
  title: z.string().trim().min(1).max(100),
  scope: z.string().trim().min(1).max(1000),
  amount: z.number().int().positive().max(2147483647),
  includesRitual: z.boolean(),
});
const messages: Record<string, string> = {
  QUOTE_DISABLED: "이 대화에서는 견적을 이용할 수 없습니다.",
  INQUIRY_FORBIDDEN: "견적을 확인할 권한이 없습니다.",
  INQUIRY_CONFLICT: "견적 상태가 변경됐습니다. 새로고침해 주세요.",
  INQUIRY_SEND_RESTRICTED: "전송이 제한된 대화입니다.",
  SUPPORT_REQUEST_CONFLICT: "이 요청은 다른 견적에 사용됐습니다. 목록을 확인해 주세요.",
};
async function quoteRpc<T extends { actorId: string }>(
  context: { userId: string; supabase: unknown },
  actorId: string,
  name: string,
  args: Record<string, unknown>,
  schema: z.ZodType<T>,
) {
  if (context.userId !== actorId) throw new Error("계정이 변경됐습니다.");
  const client = context.supabase as {
    rpc: (
      name: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{
      data: unknown;
      error: { message: string } | null;
    }>;
  };
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(messages[error.message] ?? "견적을 처리하지 못했습니다.");
  const result = schema.safeParse(data);
  if (!result.success || result.data.actorId !== actorId)
    throw new Error("견적 응답을 확인하지 못했습니다.");
  return result.data;
}
export const listCounselorQuoteRoomsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        actorId: uuid,
        counselorId: uuid,
        page: z.number().int().positive().max(2147483647),
      })
      .strict()
      .parse(raw),
  )
  .handler(({ context, data }) =>
    quoteRpc(
      context,
      data.actorId,
      "counselor_inquiry_quote_rooms",
      { _counselor_id: data.counselorId, _page: data.page },
      counselorRooms,
    ),
  );

export const inquiryQuotesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    room.extend({ page: z.number().int().min(1).max(2147483647) }).parse(raw),
  )
  .handler(({ context, data }) =>
    quoteRpc(
      context,
      data.actorId,
      "inquiry_quote_list",
      {
        _room_id: data.roomId,
        _page: data.page,
      },
      list,
    ),
  );
export const offerInquiryQuoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => input.parse(raw))
  .handler(({ context, data }) =>
    quoteRpc(
      context,
      data.actorId,
      "inquiry_quote_offer",
      {
        _room_id: data.roomId,
        _request_id: data.requestId,
        _title: data.title,
        _scope: data.scope,
        _amount: data.amount,
        _includes_ritual: data.includesRitual,
      },
      receipt,
    ),
  );
export const requestInquiryQuoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => room.extend({ quoteId: uuid }).parse(raw))
  .handler(({ context, data }) =>
    quoteRpc(
      context,
      data.actorId,
      "inquiry_quote_request",
      { _room_id: data.roomId, _quote_id: data.quoteId },
      receipt.extend({ requestedAt: z.string() }),
    ),
  );
export const decideInquiryQuoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => room.extend({ quoteId: uuid, status: decision }).parse(raw))
  .handler(({ context, data }) =>
    quoteRpc(
      context,
      data.actorId,
      "inquiry_quote_decide",
      {
        _room_id: data.roomId,
        _quote_id: data.quoteId,
        _status: data.status,
      },
      receipt,
    ),
  );
