import { z } from "zod";

const trimmed = (max: number) => z.string().trim().max(max);
export const catalogQuerySchema = z
  .object({
    query: trimmed(80).default(""),
    region: trimmed(40).default(""),
    concern: trimmed(30).default(""),
    field: z.enum(["all", "tarot"]).default("all"),
    method: z.enum(["all", "booking"]).default("all"),
    online: z.boolean().default(false),
    today: z.boolean().default(false),
    noteSupport: z.boolean().optional(),
    coupons: z.boolean().default(false),
    sort: z.enum(["name", "newest", "price_asc", "reviews", "rating"]).default("name"),
    page: z.number().int().min(1).max(1000).default(1),
    size: z.number().int().min(1).max(24).default(12),
  })
  .strict();
/** An omitted coupon condition means false in the catalog RPC. Keep true explicit. */
export function catalogRpcQuery(input: z.infer<typeof catalogQuerySchema>) {
  const { coupons, ...query } = input;
  return coupons ? { ...query, coupons: true } : query;
}
export const counselorIdSchema = z.object({ counselorId: z.string().uuid() }).strict();
export const favoriteSchema = counselorIdSchema.extend({ favorite: z.boolean() });
export const recordSearchSchema = z.object({ query: trimmed(80).min(1) }).strict();
export const deleteSearchSchema = z.object({ searchId: z.string().uuid().nullable() }).strict();
export const deleteViewsSchema = z.object({ counselorId: z.string().uuid().nullable() }).strict();
export const catalogManagementSchema = z
  .object({ counselorId: z.string().uuid().optional() })
  .strict();
export function isSafeCatalogUrl(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (
      /^https:\/\/[A-Za-z0-9.-]+(?::443)?(?:[/?#][^\s]*)?$/.test(value) &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
const tags = (count: number) =>
  z
    .array(trimmed(30).min(1))
    .max(count)
    .refine((items) => new Set(items).size === items.length, "중복 태그를 제거해주세요.");
export const catalogPublicLinkSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().min(0),
    label: trimmed(80).min(1),
    url: trimmed(2048).min(1).refine(isSafeCatalogUrl, "HTTPS 링크만 입력해주세요."),
  })
  .strict();
export const catalogManagedLinkSchema = catalogPublicLinkSchema
  .extend({
    hidden: z.boolean(),
    moderationRevision: z.number().int().min(0),
  })
  .strict();
export const catalogLinkInputSchema = catalogPublicLinkSchema
  .partial({ id: true, revision: true })
  .refine(
    (link) => (link.id === undefined) === (link.revision === undefined),
    "최신 링크를 확인해주세요.",
  );
export const counselorProfileSchema = z
  .object({
    counselorId: z.string().uuid(),
    revision: z.number().int().min(0),
    region: trimmed(40),
    fields: z.array(z.literal("tarot")).length(1),
    methods: z.array(z.literal("booking")).length(1),
    concernTags: tags(10),
    styleTags: tags(8),
    introduction: trimmed(6000),
    photoUrl: trimmed(2048).refine(isSafeCatalogUrl, "HTTPS 공개 사진 주소만 입력해주세요."),
    cases: z
      .array(z.object({ title: trimmed(100).min(1), body: trimmed(3000).min(1) }).strict())
      .max(5),
    blogLinks: z
      .array(catalogLinkInputSchema)
      .max(5)
      .refine(
        (links) =>
          new Set(links.filter((link) => link.id).map((link) => link.id)).size ===
          links.filter((link) => link.id).length,
        "중복 링크를 확인해주세요.",
      ),
  })
  .strict();
