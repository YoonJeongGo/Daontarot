import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { PublicationDetail, PublicationPage } from "./publication.types";

const messages: Record<string, string> = {
  PUBLICATION_AUTH_REQUIRED: "로그인이 필요합니다.",
  PUBLICATION_FORBIDDEN: "관리자만 공개 상태를 변경할 수 있습니다.",
  PUBLICATION_NOT_FOUND: "소개를 찾을 수 없거나 접근 권한이 없습니다.",
  PUBLICATION_INVALID: "사유를 5~1,000자로 입력해 주세요.",
  PUBLICATION_CONFIRM_REQUIRED: "공개 변경 내용을 확인해 주세요.",
  PUBLICATION_CONFLICT: "소개 또는 일정이 변경됐습니다. 최신 내용을 불러와 다시 확인해 주세요.",
  PUBLICATION_REQUEST_CONFLICT: "요청 내용이 달라졌습니다. 최신 내용을 다시 확인해 주세요.",
  PUBLICATION_INCOMPLETE: "누락 항목을 준비한 뒤 공개해 주세요.",
};
async function rpc<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (
    client as {
      rpc: (
        name: string,
        args: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (error || data == null) {
    const code = error?.message?.match(/\bPUBLICATION_[A-Z_]+\b/)?.[0] ?? "";
    throw new Error(messages[code] ?? "공개 상태를 처리하지 못했습니다. 다시 시도해 주세요.");
  }
  return data as T;
}
function validate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error("입력 내용을 확인해 주세요.");
  return result.data;
}
export const getPublicationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    validate(z.object({ counselorId: z.string().uuid() }).strict(), raw),
  )
  .handler(
    ({ data, context }): Promise<PublicationDetail> =>
      rpc(context.supabase, "publication_get", { _counselor_id: data.counselorId }),
  );
export const listPublicationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    validate(
      z
        .object({
          query: z.string().max(100).default(""),
          page: z.number().int().min(1).max(10000).default(1),
        })
        .strict(),
      raw,
    ),
  )
  .handler(
    ({ data, context }): Promise<PublicationPage> =>
      rpc(context.supabase, "publication_list", { _query: data.query, _page: data.page }),
  );
export const setPublicationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    validate(
      z
        .object({
          counselorId: z.string().uuid(),
          active: z.boolean(),
          expectedRevision: z.number().int().positive(),
          reviewToken: z.string().regex(/^[a-f0-9]{32}$/),
          reason: z.string().trim().min(5).max(1000),
          confirmed: z.literal(true),
          requestId: z.string().uuid(),
        })
        .strict(),
      raw,
    ),
  )
  .handler(
    ({ data, context }): Promise<PublicationDetail> =>
      rpc(context.supabase, "publication_set_state", {
        _counselor_id: data.counselorId,
        _active: data.active,
        _expected_revision: data.expectedRevision,
        _review_token: data.reviewToken,
        _reason: data.reason,
        _confirmed: data.confirmed,
        _request_id: data.requestId,
      }),
  );
