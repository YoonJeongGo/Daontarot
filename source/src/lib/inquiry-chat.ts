import { z } from "zod";
import { inquiryPurposeKinds, type InquiryPurpose } from "./inquiry-purpose";
const uuid = z.string().uuid();
const sequence = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const inquiryRoomSchema = z.object({ roomId: uuid }).strict();
export const inquiryOpenSchema = z
  .object({ counselorId: uuid, bookingId: uuid.nullable().default(null) })
  .strict();
export const inquiryListSchema = z
  .object({
    query: z.string().trim().max(80).default(""),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict();
export const inquiryInboxStatuses = [
  "all",
  "inquiry",
  "pending",
  "confirmed",
  "completed",
  "cancelled",
] as const;
export type InquiryInboxStatus = (typeof inquiryInboxStatuses)[number];
export const inquiryInboxSchema = inquiryListSchema
  .extend({ status: z.enum(inquiryInboxStatuses).default("all") })
  .strict();
export const inquiryMessagesSchema = inquiryRoomSchema
  .extend({
    afterSeq: sequence.nullable().default(null),
    beforeSeq: sequence.min(1).nullable().default(null),
  })
  .strict()
  .refine((v) => v.afterSeq === null || v.beforeSeq === null);
export const inquirySendSchema = inquiryRoomSchema
  .extend({
    body: z.string().trim().min(1).max(4000),
    requestId: uuid,
    expectedActorId: uuid.optional(),
  })
  .strict();
export const inquiryReadSchema = inquiryRoomSchema.extend({ throughSeq: sequence }).strict();
export const inquiryRestrictSchema = inquiryRoomSchema
  .extend({
    restricted: z.boolean(),
    reason: z.string().trim().min(1).max(500),
    revision: sequence,
  })
  .strict();
export const inquiryReportSchema = inquiryRoomSchema
  .extend({
    messageSeq: sequence.min(1),
    reason: z.enum(["harassment", "privacy", "spam", "other"]),
    detail: z.string().trim().max(500),
  })
  .strict();
export const inquiryReportsSchema = z
  .object({
    status: z.enum(["all", "open", "reviewed", "dismissed"]).default("open"),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict();
export const inquiryReportIdSchema = z.object({ reportId: uuid }).strict();
export const inquiryReviewSchema = inquiryReportIdSchema
  .extend({
    status: z.enum(["open", "reviewed", "dismissed"]),
    revision: sequence,
    restrictSender: z.boolean(),
    restrictionRevision: sequence,
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type InquiryRoom = {
  id: string;
  counselorId: string;
  peerLabel: string;
  amCustomer: boolean;
  lastSeq: number;
  updatedAt: string;
  lastMessagePreview: string | null;
  readSeq: number;
  peerReadSeq: number;
  unreadCount: number;
  canSend: boolean;
  peerRestrictedByMe: boolean;
  bookingIds: string[];
  serviceQuotesEnabled?: boolean;
  phoneTrialEnabled?: boolean;
  purpose?: InquiryPurpose | null;
};
export type InquiryMessage = { seq: number; mine: boolean; body: string; createdAt: string };
export type InquiryPage = {
  actorId: string;
  room: InquiryRoom;
  messages: InquiryMessage[];
  hasMore: boolean;
  hasEarlier: boolean;
};
export type InquiryRooms = {
  actorId: string;
  items: InquiryRoom[];
  total: number;
  page: number;
  size: number;
};
export type InquiryInboxRoom = InquiryRoom & {
  inboxStatus: Exclude<InquiryInboxStatus, "all">;
  representativeBooking: null | {
    id: string;
    status: "pending_payment" | "confirmed" | "completed" | "cancelled";
    scheduledAt: string;
  };
};
export type InquiryInboxRooms = Omit<InquiryRooms, "items"> & {
  items: InquiryInboxRoom[];
  counts: Record<InquiryInboxStatus, number>;
};
export type InquiryRestriction = {
  actorId: string;
  restricted: boolean;
  reason: string;
  revision: number;
};
// A missing permission flag is not an unrestricted room. These response schemas
// require both directions and project only the participant-facing fields.
export const inquiryRoomResponseSchema = z.object({
  id: uuid,
  counselorId: uuid,
  peerLabel: z.string(),
  amCustomer: z.boolean(),
  lastSeq: sequence,
  updatedAt: z.string(),
  lastMessagePreview: z.string().nullable(),
  readSeq: sequence,
  peerReadSeq: sequence,
  unreadCount: sequence,
  canSend: z.boolean(),
  peerRestrictedByMe: z.boolean(),
  bookingIds: z.array(uuid),
  serviceQuotesEnabled: z.boolean().optional(),
  phoneTrialEnabled: z.boolean().optional(),
  purpose: z
    .object({
      kind: z.enum(inquiryPurposeKinds),
      bookingId: uuid.nullable(),
      revision: sequence,
      updatedAt: z.string(),
    })
    .nullable()
    .optional(),
});
export const inquiryPageResponseSchema = z.object({
  actorId: uuid,
  room: inquiryRoomResponseSchema,
  messages: z.array(
    z.object({
      seq: sequence.min(1),
      mine: z.boolean(),
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
  hasEarlier: z.boolean(),
  hasMore: z.boolean(),
});
export const inquirySendReceiptSchema = z.object({
  actorId: uuid,
  seq: sequence.min(1),
  duplicate: z.boolean(),
});
export const inquiryRoomsResponseSchema = z.object({
  actorId: uuid,
  items: z.array(inquiryRoomResponseSchema),
  total: sequence,
  page: sequence.min(1),
  size: sequence.min(1),
});
export const inquiryInboxResponseSchema = inquiryRoomsResponseSchema.extend({
  items: z.array(
    inquiryRoomResponseSchema.extend({
      inboxStatus: z.enum(["inquiry", "pending", "confirmed", "completed", "cancelled"]),
      representativeBooking: z
        .object({
          id: uuid,
          status: z.enum(["pending_payment", "confirmed", "completed", "cancelled"]),
          scheduledAt: z.string(),
        })
        .nullable(),
    }),
  ),
  counts: z.object({
    all: sequence,
    inquiry: sequence,
    pending: sequence,
    confirmed: sequence,
    completed: sequence,
    cancelled: sequence,
  }),
});
export const inquiryRestrictionResponseSchema = z.object({
  actorId: uuid,
  restricted: z.boolean(),
  reason: z.string(),
  revision: sequence,
});
export const inquiryRestrictionReceiptSchema = z.object({ actorId: uuid, revision: sequence });
export type InquiryReport = {
  id: string;
  roomId: string;
  messageSeq: number;
  reason: string;
  detail: string;
  status: "open" | "reviewed" | "dismissed";
  revision: number;
  createdAt: string;
};
export type InquiryReports = {
  actorId: string;
  items: InquiryReport[];
  total: number;
  page: number;
  size: number;
};
export type InquiryReportDetail = InquiryReport & {
  actorId: string;
  message: string;
  messageAt: string;
  adminRestricted: boolean;
  restrictionRevision: number;
};
export function mergeInquiryMessages(previous: InquiryMessage[], incoming: InquiryMessage[]) {
  const bySequence = new Map(previous.map((m) => [m.seq, m]));
  for (const message of incoming) bySequence.set(message.seq, message);
  return [...bySequence.values()].sort((a, b) => a.seq - b.seq);
}
