import { z } from "zod";
import type { CounselorCard } from "./catalog.types";
import { catalogQuerySchema } from "./catalog-input";

export const DISCOVERY_TOPICS = ["연애", "관계", "진로", "가족", "금전", "마음"] as const;
export const DISCOVERY_AREAS = [
  ["seoul", "서울", 37.6, 127.0],
  ["busan", "부산", 35.2, 129.1],
  ["daegu", "대구", 35.9, 128.6],
  ["incheon", "인천", 37.5, 126.7],
  ["gwangju", "광주", 35.2, 126.9],
  ["daejeon", "대전", 36.4, 127.4],
  ["ulsan", "울산", 35.5, 129.3],
  ["sejong", "세종", 36.5, 127.3],
  ["gyeonggi", "경기", 37.3, 127.0],
  ["gangwon", "강원", 37.9, 127.7],
  ["chungbuk", "충북", 36.6, 127.5],
  ["chungnam", "충남", 36.7, 126.7],
  ["jeonbuk", "전북", 35.8, 127.1],
  ["jeonnam", "전남", 34.8, 126.5],
  ["gyeongbuk", "경북", 36.6, 128.5],
  ["gyeongnam", "경남", 35.2, 128.7],
  ["jeju", "제주", 33.5, 126.5],
] as const;
const topics = z
  .array(z.enum(DISCOVERY_TOPICS))
  .max(6)
  .refine((xs) => new Set(xs).size === xs.length);
const coarseNumber = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-8);
export const coarseOriginSchema = z
  .object({ latitude: coarseNumber(-90, 90), longitude: coarseNumber(-180, 180) })
  .strict();
export const discoveryCatalogSchema = catalogQuerySchema.omit({ page: true, size: true });
export const discoverySchema = z
  .object({
    mode: z.enum(["concerns", "nearby", "regular"]),
    concerns: topics,
    origin: coarseOriginSchema.nullable(),
    page: z.number().int().min(1).max(1000),
    catalog: discoveryCatalogSchema.optional(),
  })
  .strict()
  .refine((value) => value.mode !== "nearby" || value.origin !== null);
export type DiscoveryOptions = z.infer<typeof discoverySchema>;
export type CoarseOrigin = z.infer<typeof coarseOriginSchema>;
export function coarseOrigin(latitude: number, longitude: number): CoarseOrigin {
  return coarseOriginSchema.parse({
    latitude: Math.round(latitude * 10) / 10,
    longitude: Math.round(longitude * 10) / 10,
  });
}
export const saveDiscoveryPreferencesSchema = z
  .object({ concerns: topics, revision: z.number().int().min(0) })
  .strict();
export const catalogTopicSchema = z.object({ topic: z.enum(DISCOVERY_TOPICS) }).strict();
export const catalogExtensionIdSchema = z.object({ counselorId: z.string().uuid() }).strict();
export const catalogExtensionSchema = catalogExtensionIdSchema
  .extend({
    revision: z.number().int().min(0),
    area: z.string().refine((code) => code === "" || DISCOVERY_AREAS.some((a) => a[0] === code)),
    faqs: z
      .array(
        z
          .object({
            question: z.string().trim().min(1).max(160),
            answer: z.string().trim().min(1).max(3000),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
export const catalogFaqPublishSchema = catalogExtensionIdSchema
  .extend({
    revision: z.number().int().min(0),
    publicationRevision: z.number().int().min(0),
    publish: z.boolean(),
  })
  .strict();
export type CatalogPreferences = {
  actorId: string;
  concerns: (typeof DISCOVERY_TOPICS)[number][];
  revision: number;
};
export type RegularRatio = {
  days: number;
  minimumMembers: number;
  status: "available" | "insufficient_data";
  percentage: number | null;
};
export type PublicArea = { code: string; label: string; latitude: number; longitude: number };
export type CatalogExtensions = {
  counselorId: string;
  area: PublicArea | null;
  faqs: { question: string; answer: string }[];
  regularRatio: RegularRatio;
  waitingStatus: "not_offered";
};
export type CatalogExtensionManagement = z.infer<typeof catalogExtensionSchema> & {
  actorId: string;
  publicationRevision: number;
  published: boolean;
};
export type DiscoveryPage = {
  items: (CounselorCard & {
    matchedConcerns: string[];
    distanceKm: number | null;
    area: PublicArea | null;
    regularRatio: RegularRatio;
  })[];
  total: number;
  page: number;
  size: number;
  mode: DiscoveryOptions["mode"];
};
const dateKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
  });
export const popularTopicsSchema = z
  .object({
    days: z.literal(7),
    minimumMembers: z.literal(5),
    items: z
      .array(z.object({ topic: z.enum(DISCOVERY_TOPICS) }).strict())
      .max(6)
      .refine((items) => new Set(items.map(({ topic }) => topic)).size === items.length),
    computedAt: z.string().datetime({ offset: true }).optional(),
    windowStart: dateKey.optional(),
    windowEnd: dateKey.optional(),
    timeZone: z.literal("Asia/Seoul").optional(),
  })
  .strict()
  .refine((value) => {
    const metadata = [value.computedAt, value.windowStart, value.windowEnd, value.timeZone];
    // The separate SQL141 environment still returns the original projection.
    if (metadata.every((item) => item === undefined)) return true;
    if (metadata.some((item) => item === undefined)) return false;
    const instant = Date.parse(value.computedAt!);
    if (!Number.isFinite(instant)) return false;
    const koreanDate = new Date(instant + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return (
      value.windowEnd === koreanDate &&
      Date.parse(`${value.windowEnd}T00:00:00Z`) - Date.parse(`${value.windowStart}T00:00:00Z`) ===
        6 * 86_400_000
    );
  }, "인기 고민의 집계 정보를 확인할 수 없습니다.");
export type PopularTopics = z.infer<typeof popularTopicsSchema>;
