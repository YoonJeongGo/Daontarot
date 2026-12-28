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
    let subscribed = false;
    const refresh = () => {
      if (active && document.visibilityState === "visible" && navigator.onLine !== false)
        latest.current();
    };
    const reflectConnection = () => {
      if (!active) return;
      setState(navigator.onLine === false ? "offline" : subscribed ? "connected" : "reconnecting");
    };
    const online = () => {
      reflectConnection();
      refresh();
    };
    setState(navigator.onLine === false ? "offline" : "connecting");
    void import("@/integrations/supabase/client")
      .then(async ({ supabase }) => {
        if (!active) return;
        if (!session?.access_token) {
          reflectConnection();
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
            subscribed = status === "SUBSCRIBED";
            reflectConnection();
            if (subscribed) refresh();
          });
        dispose = () => {
          void supabase.removeChannel(channel);
        };
      })
      .catch(() => {
        if (active) reflectConnection();
      });
    // A lost subscription cannot suppress catch-up. This also covers browser sleep/restore.
    window.addEventListener("online", online);
    window.addEventListener("offline", reflectConnection);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      dispose?.();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", reflectConnection);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [actorId, roomId, session?.access_token]);
  useEffect(() => {
    if (state === "offline") return;
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === "visible" && navigator.onLine !== false) latest.current();
      },
      state === "connected" ? 15000 : roomId ? 4000 : 9000,
    );
    return () => window.clearInterval(timer);
  }, [state, roomId, actorId]);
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
    unreadAfter: number | null;
    messages: InquiryMessage[];
    loading: boolean;
    loadingEarlier: boolean;
    older: boolean;
    error: string | null;
  }>({
    key,
    room: null,
    unreadAfter: null,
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
    let queuedEarlier = false;
    let unreadAfter: number | null = null;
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
      unreadAfter: null,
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
        while (valid() && document.visibilityState === "visible" && readTarget > lastRead) {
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
        if (older) queuedEarlier = true;
        else queued = true;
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
          if (initial && response.room.unreadCount > 0) unreadAfter = response.room.readSeq;
          lastRead = Math.max(lastRead, response.room.readSeq);
          if (response.messages.length)
            messages = mergeInquiryMessages(messages, response.messages);
          if (response.hasMore && !older && highest === (messages.at(-1)?.seq ?? 0))
            throw new Error("cursor_did_not_advance");
          if (initial || older) hasEarlier = response.hasEarlier;
          initial = false;
          more = !older && response.hasMore;
          pages++;
          setState({
            key,
            room: response.room,
            unreadAfter,
            messages,
            loading: false,
            loadingEarlier: false,
            older: hasEarlier,
            error: null,
          });
          if (more && pages >= 100) throw new Error("catch_up_limit");
        } while (more && valid());
        if (readTarget > lastRead) void saveRead();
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
        if (valid() && queuedEarlier && hasEarlier) {
          queuedEarlier = false;
          void fetchPage(true);
        } else if (valid() && queued) {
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
          unreadAfter: null,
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
