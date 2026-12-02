import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { catalogQuerySchema, catalogRpcQuery } from "./catalog-input";
import { consultedCatalogReadError, parseConsultedCatalogResult } from "./catalog-consulted";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

export const listConsultedCounselorsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const result = catalogQuerySchema.safeParse(raw);
    if (!result.success) throw Error("검색 조건을 확인해 주세요.");
    return result.data;
  })
  .handler(async ({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    let response: { data: unknown; error: unknown };
    try {
      response = await (
        context.supabase as unknown as {
          rpc(
            name: string,
            args: Record<string, unknown>,
          ): PromiseLike<{ data: unknown; error: unknown }>;
        }
      ).rpc("list_my_catalog_counselors", { _query: catalogRpcQuery(data) });
    } catch {
      throw Error(consultedCatalogReadError);
    }
    if (!response || response.error) {
      const error = response?.error;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P0001" &&
        "message" in error &&
        error.message === "CATALOG_AUTH_REQUIRED"
      )
        throw Error(AUTHENTICATION_REQUIRED_MESSAGE);
      throw Error(consultedCatalogReadError);
    }
    return parseConsultedCatalogResult(response.data, context.userId, data);
  });
