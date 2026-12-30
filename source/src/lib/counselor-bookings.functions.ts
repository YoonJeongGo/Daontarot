import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { counselorBookingSearchSchema } from "./counselor-bookings";

const pageSize = 10;
export const getCounselorWorkspaceAccessFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context: { supabase, userId } }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    const { data, error } = await supabase
      .from("tarotists")
      .select("user_id,is_active")
      .eq("user_id", userId)
      .order("is_active", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || (data && data.user_id !== userId)) throw Error("상담 프로필을 확인하지 못했어요.");
    return { actorId: userId, ownsProfile: !!data, hasActiveProfile: data?.is_active === true };
  });

export const listCounselorBookingsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => counselorBookingSearchSchema.parse(raw))
  .handler(async ({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    const { supabase, userId } = context;
    const failure = "담당 예약을 불러오지 못했어요.";
    const owned = await supabase
      .from("tarotists")
      .select("id,name,user_id")
      .eq("user_id", userId)
      .order("name")
      .order("id");
    if (owned.error || !owned.data || owned.data.some((p) => p.user_id !== userId))
      throw Error(failure);
    const profiles = owned.data.map(({ id, name }) => ({ id, name }));
    const profile = data.profile
      ? profiles.find((p) => p.id === data.profile)
      : profiles.length === 1
        ? profiles[0]
        : undefined;
    const base = { actorId: userId, profiles, profile: profile ?? null, size: pageSize };
    if (!profile) return { ...base, page: 1, total: 0, items: [] };
    // Bind ownership on BOTH queries, including for callers with wider RLS access.
    const scoped = (head: boolean) => {
      let q = supabase
        .from("bookings")
        .select(
          "id,is_instant,payment_environment,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,reschedule_status,pending_reschedule_date,pending_reschedule_time,booking_date,booking_time,status,party_size,duration_min,price,tarotists!inner(id,user_id)",
          { count: "exact", head },
        )
        .eq("tarotist_id", profile.id)
        .eq("tarotists.user_id", userId);
      if (data.status !== "all") q = q.eq("status", data.status);
      return q;
    };
    const count = await scoped(true);
    if (count.error || count.count === null) throw Error(failure);
    const page = Math.min(data.page, Math.max(1, Math.ceil(count.count / pageSize)));
    const offset = (page - 1) * pageSize;
    const result = await scoped(false)
      .order("booking_date", { ascending: false })
      .order("booking_time", { ascending: false })
      .order("id")
      .range(offset, offset + pageSize - 1);
    if (
      result.error ||
      !result.data ||
      result.count === null ||
      (page > 1 && result.count <= offset) ||
      result.data.some(
        (row) => row.tarotists?.id !== profile.id || row.tarotists?.user_id !== userId,
      )
    )
      throw Error(failure);
    const items = result.data.map(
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
        status,
        party_size,
        duration_min,
        price,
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
        status,
        party_size,
        duration_min,
        price,
      }),
    );
    return { ...base, page, total: result.count, items };
  });
