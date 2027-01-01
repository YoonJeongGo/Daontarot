import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export function useAccountUnreadCount(userId: string | undefined) {
  // Keep this count authoritative across reconnects, retries and account switches.
  const [unreadState, setUnreadState] = useState({ ownerId: "", count: 0 });
  const unreadCount = unreadState.ownerId === userId ? unreadState.count : 0;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let generation = 0;
    const refresh = async () => {
      if (cancelled) return;
      const current = ++generation;
      const { count, error } = await supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .is("read_at", null);
      if (!cancelled && current === generation && !error)
        setUnreadState({ ownerId: userId, count: count ?? 0 });
    };
    void refresh();
    const channel = supabase
      .channel(`mypage-notif:${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        () => {
          void refresh();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void refresh();
      });
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("notifications-sync");
      bc.onmessage = (event) => {
        if (event.data?.type === "read" && event.data?.userId === userId) void refresh();
      };
    } catch {
      /* Realtime and focus remain available. */
    }
    const focus = () => {
      void refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      cancelled = true;
      ++generation;
      void supabase.removeChannel(channel);
      bc?.close();
      window.removeEventListener("focus", focus);
    };
  }, [userId]);
  return unreadCount;
}
