import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { callCatalogManagement, parseCatalogManagementInput } from "./catalog-management-feedback";
import { withCatalogVacation } from "./catalog-vacation";
import {
  catalogExtensionIdSchema,
  catalogExtensionSchema,
  catalogFaqPublishSchema,
  catalogTopicSchema,
  discoverySchema,
  popularTopicsSchema,
  saveDiscoveryPreferencesSchema,
} from "./catalog-discovery";
import type {
  CatalogExtensionManagement,
  CatalogExtensions,
  CatalogPreferences,
  DiscoveryPage,
} from "./catalog-discovery";

async function rpc<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await (
    client as {
      rpc: (
        name: string,
        args: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: unknown }>;
    }
  ).rpc(name, args);
  if (error || !data || typeof data !== "object")
    throw new Error("정보를 저장하거나 불러오지 못했습니다. 권한과 최신 내용을 확인해주세요.");
  return data as T;
}
export const getCatalogPreferencesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    rpc<CatalogPreferences>(context.supabase, "get_my_catalog_preferences"),
  );
export const saveCatalogPreferencesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => saveDiscoveryPreferencesSchema.parse(input))
  .handler(({ context, data }) =>
    rpc<CatalogPreferences>(context.supabase, "save_my_catalog_preferences", {
      _concerns: data.concerns,
      _revision: data.revision,
    }),
  );
export const recordCatalogTopicFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => catalogTopicSchema.parse(input))
  .handler(({ context, data }) =>
    rpc<{ actorId: string; changed: boolean }>(context.supabase, "record_catalog_topic", {
      _topic: data.topic,
    }),
  );
export const getPopularCatalogTopicsFn = createServerFn({ method: "GET" }).handler(async () => {
  const { publicSupabase } = await import("@/server/public-supabase");
  return popularTopicsSchema.parse(
    await rpc<unknown>(publicSupabase(), "get_catalog_popular_topics"),
  );
});
// Location is rounded before sending. POST keeps it out of navigation/search URLs.
export const listCatalogDiscoveryFn = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => discoverySchema.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "no-store");
    const { publicSupabase } = await import("@/server/public-supabase");
    const result = await rpc<DiscoveryPage>(publicSupabase(), "list_catalog_discovery", {
      _options: data,
    });
    return { ...result, items: result.items.map(withCatalogVacation) };
  });
export const getCatalogExtensionsFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => catalogExtensionIdSchema.parse(input))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return rpc<CatalogExtensions>(publicSupabase(), "get_catalog_extensions", {
      _counselor_id: data.counselorId,
    });
  });
export const getCatalogExtensionManagementFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseCatalogManagementInput(catalogExtensionIdSchema, input))
  .handler(({ context, data }) =>
    callCatalogManagement(
      context.supabase,
      "get_catalog_extension_management",
      {
        _counselor_id: data.counselorId,
      },
      (value) => extensionManagementResult(value, context.userId, data.counselorId),
    ),
  );
export const saveCatalogExtensionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseCatalogManagementInput(catalogExtensionSchema, input))
  .handler(({ context, data }) =>
    callCatalogManagement(
      context.supabase,
      "save_catalog_extensions",
      {
        _settings: data,
      },
      (value) => extensionManagementResult(value, context.userId, data.counselorId),
    ),
  );
export const publishCatalogFaqsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseCatalogManagementInput(catalogFaqPublishSchema, input))
  .handler(({ context, data }) =>
    callCatalogManagement(
      context.supabase,
      "publish_catalog_faqs",
      {
        _counselor_id: data.counselorId,
        _revision: data.revision,
        _publication_revision: data.publicationRevision,
        _publish: data.publish,
      },
      (value) => extensionManagementResult(value, context.userId, data.counselorId),
    ),
  );

const extensionManagementSchema = catalogExtensionSchema
  .extend({
    actorId: z.string().uuid(),
    publicationRevision: z.number().int().min(0),
    published: z.boolean(),
  })
  .strict();

function extensionManagementResult(
  value: unknown,
  actorId: string,
  counselorId: string,
): CatalogExtensionManagement {
  const result = extensionManagementSchema.parse(value);
  if (result.actorId !== actorId || result.counselorId !== counselorId)
    throw new Error("Management response scope mismatch");
  return result;
}
