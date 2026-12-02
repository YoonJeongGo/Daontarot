import { useEffect, useRef } from "react";
import { useAuth } from "./auth";
export function useAudioNoteEvents(
  actorId: string,
  bookingId: string,
  refresh: () => void,
  invalidate: () => void,
) {
  const { session } = useAuth(),
    latest = useRef(refresh),
    revoke = useRef(invalidate);
  latest.current = refresh;
  revoke.current = invalidate;
  useEffect(() => {
    let active = true,
      dispose: (() => void) | undefined;
    const reload = () => {
      if (active) latest.current();
    };
    const changed = () => {
      if (active) {
        revoke.current();
        reload();
      }
    };
    const offline = () => {
      if (active) revoke.current();
    };
    void import("@/integrations/supabase/client")
      .then(async ({ supabase }) => {
        if (!active || !session?.access_token) return;
        await supabase.realtime.setAuth(session.access_token);
        if (!active) return;
        const channel = supabase
          .channel(`audio-note:${actorId}:${bookingId}:${crypto.randomUUID()}`)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "audio_note_events",
              filter: `booking_id=eq.${bookingId}`,
            },
            changed,
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") reload();
            else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) offline();
          });
        dispose = () => {
          void supabase.removeChannel(channel);
        };
      })
      .catch(reload);
    const timer = window.setInterval(reload, 5000);
    window.addEventListener("online", changed);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", changed);
    return () => {
      active = false;
      dispose?.();
      clearInterval(timer);
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [actorId, bookingId, session?.access_token]);
}
