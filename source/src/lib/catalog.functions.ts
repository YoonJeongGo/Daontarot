import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  catalogManagementSchema,
  catalogManagedLinkSchema,
  catalogPublicLinkSchema,
  catalogQuerySchema,
  catalogRpcQuery,
  counselorIdSchema,
  counselorProfileSchema,
  deleteSearchSchema,
  deleteViewsSchema,
  favoriteSchema,
  recordSearchSchema,
} from "./catalog-input";
import type {
  CatalogManagement,
  CatalogMutationResult,
  CounselorLibrary,
  CounselorPage,
  CounselorProfile,
} from "./catalog.types";
import { callCatalogManagement, parseCatalogManagementInput } from "./catalog-management-feedback";
import { withCatalogVacation } from "./catalog-vacation";
import { venueState } from "./counselor-venue";

// Validate the management projection before it can replace an editor's baseline.
// Public card extensions may evolve independently; existing optional card metadata
// is retained, while management identity and editable values are always checked.
const managementResultSchema = z
  .object({
    actorId: z.string().uuid(),
    isAdmin: z.boolean(),
    counselors: z.array(z.object({ id: z.string().uuid(), name: z.string() }).strict()),
    selected: z
      .object({
        id: z.string().uuid(),
        name: z.string(),
        title: z.string(),
        specialty: z.string(),
        photoUrl: z.string().nullable(),
        price30min: z.number(),
        region: z.string(),
        fields: z.array(z.literal("tarot")),
        methods: z.array(z.literal("booking")),
        concernTags: z.array(z.string()),
        styleTags: z.array(z.string()),
        presence: z.enum(["online", "away", "offline"]),
        todayAvailable: z.boolean(),
        reviewCount: z.number().int().nonnegative(),
        averageRating: z.number().nullable(),
        createdAt: z.string(),
        introduction: z.string(),
        updatedAt: z.string().nullable(),
        revision: z.number().int().nonnegative(),
        noteListing: z
          .object({ published: z.boolean(), revision: z.number().int().nonnegative() })
          .nullable()
          .optional(),
        cases: z.array(z.object({ title: z.string(), body: z.string() }).strict()),
        blogLinks: z.array(catalogManagedLinkSchema).max(5),
      })
      .passthrough()
      .nullable(),
  })
  .strict();
function managementResult(
  value: unknown,
  actorId: string,
  counselorId?: string,
  savedRevision?: number,
): CatalogManagement {
  const result = managementResultSchema.parse(value);
  if (
    result.actorId !== actorId ||
    new Set(result.counselors.map((item) => item.id)).size !== result.counselors.length ||
    (counselorId && result.selected?.id !== counselorId) ||
    (savedRevision !== undefined && result.selected?.revision !== savedRevision) ||
    (result.selected &&
      new Set(result.selected.blogLinks.map((item) => item.id)).size !==
        result.selected.blogLinks.length) ||
    (result.selected && !result.counselors.some((item) => item.id === result.selected!.id))
  )
    throw new Error("Invalid management response");
  return { ...result, selected: result.selected ? withCatalogVacation(result.selected) : null };
}

type RpcClient = {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await (client as RpcClient).rpc(name, args);
  if (error || data === null || typeof data !== "object") {
    throw new Error(
      "요청을 처리하지 못했습니다. 로그인·접근 권한 또는 변경된 정보를 확인하고 다시 시도해주세요.",
    );
  }
  return data as T;
}
const noteListingInput = z
  .object({
    counselorId: z.string().uuid(),
    expectedActorId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    publish: z.boolean(),
  })
  .strict();
const noteListingResult = z
  .object({
    counselorId: z.string().uuid(),
    actorId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    published: z.boolean(),
  })
  .strict();
export const setCatalogNoteListingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => parseCatalogManagementInput(noteListingInput, raw))
  .handler(({ context, data }) => {
    if (context.userId !== data.expectedActorId)
      throw new Error("로그인한 계정을 다시 확인해 주세요.");
    return callCatalogManagement(
      context.supabase,
      "set_catalog_note_listing",
      { _counselor_id: data.counselorId, _revision: data.revision, _publish: data.publish },
      (raw) => {
        const row = noteListingResult.parse(raw);
        if (
          row.actorId !== context.userId ||
          row.counselorId !== data.counselorId ||
          row.published !== data.publish
        )
          throw new Error("목록 표시 상태를 다시 확인해 주세요.");
        return row;
      },
    );
  });
export const listCounselorsFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => catalogQuerySchema.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "no-store");
    const { publicSupabase } = await import("@/server/public-supabase");
    const result = await call<CounselorPage>(publicSupabase(), "list_catalog_counselors", {
      _query: catalogRpcQuery(data),
    });
    return { ...result, items: result.items.map(withCatalogVacation) };
  });
export const getCounselorProfileFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => counselorIdSchema.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "no-store");
    const { publicSupabase } = await import("@/server/public-supabase");
    const result = await call<CounselorProfile>(publicSupabase(), "get_catalog_counselor", {
      _counselor_id: data.counselorId,
    });
    const links = z.array(catalogPublicLinkSchema).max(5).safeParse(result.blogLinks);
    if (
      result.id !== data.counselorId ||
      !venueState.shape.published.optional().safeParse(result.venueNote).success ||
      !links.success ||
      new Set(links.data.map((link) => link.id)).size !== links.data.length
    )
      throw new Error("공개된 선생님 소개를 확인하지 못했습니다.");
    return { ...withCatalogVacation(result), blogLinks: links.data };
  });
export const getMyCounselorLibraryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    const result = await call<CounselorLibrary>(context.supabase, "get_my_counselor_library");
    if (result.actorId !== context.userId) throw new Error("내 선생님 목록을 확인하지 못했습니다.");
    return {
      ...result,
      favorites: result.favorites.map(withCatalogVacation),
      recentViews: result.recentViews.map((item) => ({
        ...item,
        counselor: withCatalogVacation(item.counselor),
      })),
    };
  });
export const setCounselorFavoriteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => favoriteSchema.parse(input))
  .handler(({ data, context }) =>
    call<CatalogMutationResult>(context.supabase, "set_counselor_favorite", {
      _counselor_id: data.counselorId,
      _favorite: data.favorite,
    }),
  );
export const recordCounselorViewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => counselorIdSchema.parse(input))
  .handler(({ data, context }) =>
    call<CatalogMutationResult>(context.supabase, "record_counselor_view", {
      _counselor_id: data.counselorId,
    }),
  );
export const recordCatalogSearchFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => recordSearchSchema.parse(input))
  .handler(({ data, context }) =>
    call<CatalogMutationResult>(context.supabase, "record_catalog_search", { _query: data.query }),
  );
export const deleteCatalogSearchFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => deleteSearchSchema.parse(input))
  .handler(({ data, context }) =>
    call<CatalogMutationResult>(context.supabase, "delete_catalog_search", {
      _search_id: data.searchId,
    }),
  );
export const deleteCounselorViewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => deleteViewsSchema.parse(input))
  .handler(({ data, context }) =>
    call<CatalogMutationResult>(context.supabase, "delete_counselor_views", {
      _counselor_id: data.counselorId,
    }),
  );
export const getCatalogManagementFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseCatalogManagementInput(catalogManagementSchema, input))
  .handler(({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    return callCatalogManagement(
      context.supabase,
      "get_catalog_management",
      {
        _counselor_id: data.counselorId ?? null,
      },
      (value) => managementResult(value, context.userId, data.counselorId),
    );
  });
export const saveCounselorProfileFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseCatalogManagementInput(counselorProfileSchema, input))
  .handler(({ data, context }) =>
    callCatalogManagement(context.supabase, "save_catalog_profile", { _profile: data }, (value) =>
      managementResult(value, context.userId, data.counselorId, data.revision + 1),
    ),
  );
