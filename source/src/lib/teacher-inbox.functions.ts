import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { parseYmd } from "./format-booking-date";

const uuid = z.string().uuid();
const scope = z.object({ actorId: uuid, counselorId: uuid }).strict();
const count = z.number().int().nonnegative();
const overview = z.object({
  actorId: uuid,
  counselorId: uuid,
  unread: count,
  recent: z
    .array(
      z.object({
        roomId: uuid,
        name: z.string(),
        unread: count,
        updatedAt: z.string().datetime({ offset: true }),
      }),
    )
    .max(5),
  startable: z.array(uuid).default([]),
  linked: z.array(z.object({ bookingId: uuid, roomId: uuid })),
});

export const teacherInboxFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    scope.extend({ bookingIds: z.array(uuid).max(1000) }).parse(raw),
  )
  .handler(async ({ context, data }) => {
    if (data.actorId !== context.userId) throw Error("계정이 변경되었습니다.");
    const client = context.supabase as unknown as {
      rpc(
        name: string,
        params: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: unknown }>;
    };
    const response = await client.rpc("teacher_inbox_overview", {
      _counselor_id: data.counselorId,
      _booking_ids: data.bookingIds,
    });
    const parsed = overview.safeParse(response.data);
    const requested = new Set(data.bookingIds);
    if (
      response.error ||
      !parsed.success ||
      parsed.data.actorId !== context.userId ||
      parsed.data.counselorId !== data.counselorId ||
      parsed.data.startable.some((id) => !requested.has(id)) ||
      parsed.data.linked.some((link) => !requested.has(link.bookingId))
    ) {
      throw Error("고객 문의를 확인하지 못했어요.");
    }
    return parsed.data;
  });

export const teacherProfilesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context: { supabase, userId } }) => {
    const { data, error } = await supabase
      .from("tarotists")
      .select("id,name,user_id,is_active")
      .eq("user_id", userId)
      .order("name")
      .order("id");
    if (error || !data || data.some((row) => row.user_id !== userId))
      throw Error("상담 프로필을 확인하지 못했어요.");
    return {
      actorId: userId,
      profiles: data.filter((row) => row.is_active).map(({ id, name }) => ({ id, name })),
      hasHistoryAccess: data.length > 0,
    };
  });

// One KST day, independent of the descending, paginated booking history.
export const teacherDayFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    scope.extend({ date: z.string().refine((value) => !!parseYmd(value)) }).parse(raw),
  )
  .handler(async ({ context: { supabase, userId }, data }) => {
    if (userId !== data.actorId) throw Error("계정이 변경되었습니다.");
    const result = await supabase
      .from("bookings")
      .select(
        "id,is_instant,payment_environment,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,reschedule_status,pending_reschedule_date,pending_reschedule_time,booking_date,booking_time,duration_min,party_size,price,status,tarotists!inner(id,user_id,is_active)",
        { count: "exact" },
      )
      .eq("tarotist_id", data.counselorId)
      .eq("tarotists.user_id", userId)
      .eq("tarotists.is_active", true)
      .eq("booking_date", data.date)
      .order("booking_time")
      .order("id");
    if (
      result.error ||
      !result.data ||
      result.count !== result.data.length ||
      result.data.some(
        (row) =>
          row.tarotists?.user_id !== userId ||
          !row.tarotists.is_active ||
          row.tarotists.id !== data.counselorId ||
          row.booking_date !== data.date,
      )
    )
      throw Error("선택한 날짜의 상담을 확인하지 못했어요.");
    return result.data.map(
      ({
        id,
        is_instant,
        payment_environment,
        payment_route,
        confirmation_basis,
        deposit_reported_at,
        deposit_flagged_at,
        reschedule_status,
        pending_reschedule_date,
        pending_reschedule_time,
        booking_date,
        booking_time,
        duration_min,
        party_size,
        price,
        status,
      }) => ({
        id,
        is_instant,
        payment_environment,
        payment_route,
        confirmation_basis,
        deposit_reported_at,
        deposit_flagged_at,
        reschedule_status,
        pending_reschedule_date,
        pending_reschedule_time,
        booking_date,
        booking_time,
        duration_min,
        party_size,
        price,
        status,
      }),
    );
  });

export const teacherOpenBookingInquiryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z.object({ actorId: uuid, bookingId: uuid }).strict().parse(raw),
  )
  .handler(async ({ context, data }) => {
    if (context.userId !== data.actorId) throw Error("계정이 변경되었습니다.");
    const client = context.supabase as unknown as {
      rpc(
        name: string,
        params: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: unknown }>;
    };
    const result = await client.rpc("teacher_open_booking_inquiry", {
      _actor: context.userId,
      _booking_id: data.bookingId,
    });
    const response = z
      .object({ actorId: uuid, bookingId: uuid, roomId: uuid })
      .safeParse(result.data);
    if (
      result.error ||
      !response.success ||
      response.data.actorId !== context.userId ||
      response.data.bookingId !== data.bookingId
    )
      throw Error("문의방을 열 수 없어요.");
    return response.data;
  });
