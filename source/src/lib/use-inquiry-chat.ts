import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "./auth";
import { getInquiryMessagesFn, markInquiryReadFn } from "./inquiry-chat.functions";
import { mergeInquiryMessages, type InquiryMessage, type InquiryRoom } from "./inquiry-chat";

/** Realtime carries no body. Every invalidation is reread through the caller's guarded RPC. */
export function useInquiryEvents(actorId: string, roomId: string | null, onChange: () => void) {
  const { session } = useAuth();
  const latest = useRef(onChange);
  latest.current = onChange;
  const [state, setState] = useState("connecting");
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    const refresh = () => {
      if (active) latest.current();
    };
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    void import("@/integrations/supabase/client")
      .then(async ({ supabase }) => {
        if (!active) return;
        if (!session?.access_token) {
          setState("reconnecting");
          return;
        }
        await supabase.realtime.setAuth(session.access_token);
        if (!active) return;
        const channel = supabase
          .channel(`inquiry:${actorId}:${roomId ?? "inbox"}:${crypto.randomUUID()}`)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "inquiry_events",
              ...(roomId ? { filter: `room_id=eq.${roomId}` } : {}),
            },
            refresh,
          )
          .subscribe((status) => {
            if (!active) return;
            setState(status === "SUBSCRIBED" ? "connected" : "reconnecting");
            if (status === "SUBSCRIBED") refresh();
          });
        dispose = () => {
          void supabase.removeChannel(channel);
        };
      })
      .catch(() => {
        if (active) setState("reconnecting");
      });
    // A lost subscription cannot suppress catch-up. This also covers browser sleep/restore.
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      dispose?.();
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [actorId, roomId, session?.access_token]);
  return state;
}
export function useInquiryTimeline(actorId: string, roomId: string) {
  const get = useServerFn(getInquiryMessagesFn);
  const mark = useServerFn(markInquiryReadFn);
  const key = `${actorId}:${roomId}`;
  const activeKey = useRef(key);
  activeKey.current = key;
  const [state, setState] = useState<{
    key: string;
    room: InquiryRoom | null;
    messages: InquiryMessage[];
    loading: boolean;
    loadingEarlier: boolean;
    older: boolean;
    error: string | null;
  }>({
    key,
    room: null,
    messages: [],
    loading: true,
    loadingEarlier: false,
    older: false,
    error: null,
  });
  const sync = useRef<() => void>(() => {});
  const earlier = useRef<() => void>(() => {});
  const acknowledge = useRef<(sequence: number) => void>(() => {});
  const calls = useRef({ get, mark });
  calls.current = { get, mark };
  const reload = useCallback(() => sync.current(), []);
  const loadEarlier = useCallback(() => earlier.current(), []);
  const markRead = useCallback((sequence: number) => acknowledge.current(sequence), []);
  const connection = useInquiryEvents(actorId, roomId, reload);
  useEffect(() => {
    let active = true;
    let busy = false;
    let queued = false;
    let initial = true;
    let messages: InquiryMessage[] = [];
    let lastRead = 0;
    let readBusy = false;
    let readTarget = 0;
    let hasEarlier = false;
    const valid = () => active && activeKey.current === key;
    setState({
      key,
      room: null,
      messages: [],
      loading: true,
      loadingEarlier: false,
      older: false,
      error: null,
    });
    const saveRead = async () => {
      if (readBusy || !valid() || document.visibilityState !== "visible") return;
      readBusy = true;
      try {
        while (valid() && readTarget > lastRead) {
          const throughSeq = readTarget;
          const result = await calls.current.mark({ data: { roomId, throughSeq } });
          if (!valid()) return;
          if (
            result.actorId !== actorId ||
            !Number.isSafeInteger(result.readSeq) ||
            result.readSeq < throughSeq
          )
            throw new Error("account_changed");
          lastRead = result.readSeq;
        }
      } catch {
        if (valid())
          setState((old) => ({
            ...old,
            error: "읽음 상태를 저장하지 못했어요. 새로고침하면 다시 확인합니다.",
          }));
      } finally {
        readBusy = false;
      }
    };
    acknowledge.current = (sequence) => {
      // Loading a message is not proof that a person has scrolled to it.
      if (
        !valid() ||
        !Number.isSafeInteger(sequence) ||
        sequence <= lastRead ||
        sequence > (messages.at(-1)?.seq ?? 0)
      )
        return;
      readTarget = Math.max(readTarget, sequence);
      void saveRead();
    };
    const fetchPage = async (older = false) => {
      if (!valid()) return;
      if (busy) {
        if (!older) queued = true;
        return;
      }
      busy = true;
      if (older) setState((old) => ({ ...old, loadingEarlier: true }));
      try {
        let more = true;
        let pages = 0;
        do {
          const highest = messages.at(-1)?.seq ?? 0;
          const response = await calls.current.get({
            data: {
              roomId,
              afterSeq: initial || older ? null : highest,
              beforeSeq: older ? (messages[0]?.seq ?? null) : null,
            },
          });
          if (!valid()) return;
          if (response.actorId !== actorId || response.room.id !== roomId)
            throw new Error("account_changed");
          messages = mergeInquiryMessages(messages, response.messages);
          if (initial || older) hasEarlier = response.hasEarlier;
          initial = false;
          more = !older && response.hasMore;
          pages++;
          setState({
            key,
            room: response.room,
            messages,
            loading: false,
            loadingEarlier: false,
            older: hasEarlier,
            error: null,
          });
          if (more && pages >= 100) throw new Error("catch_up_limit");
        } while (more && valid());
      } catch {
        if (valid())
          setState((old) => ({
            ...old,
            key,
            loading: false,
            loadingEarlier: false,
            error:
              "대화를 불러오거나 읽음 상태를 저장하지 못했습니다. 다시 조회하면 누락된 메시지를 이어서 확인합니다.",
          }));
      } finally {
        busy = false;
        if (valid() && queued) {
          queued = false;
          void fetchPage();
        }
      }
    };
    sync.current = () => {
      void fetchPage();
    };
    earlier.current = () => {
      void fetchPage(true);
    };
    void fetchPage();
    return () => {
      active = false;
      sync.current = () => {};
      earlier.current = () => {};
      acknowledge.current = () => {};
    };
  }, [actorId, roomId, key]);
  return {
    ...(state.key === key
      ? state
      : {
          key,
          room: null,
          messages: [],
          loading: true,
          loadingEarlier: false,
          older: false,
          error: null,
        }),
    connection,
    reload,
    loadEarlier,
    markRead,
  };
}
