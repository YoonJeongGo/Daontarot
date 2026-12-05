import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { notificationDestination } from "@/lib/notification-destination";
import { cn } from "@/lib/utils";

type Notification = {
  id: string;
  title: string;
  body: string | null;
  type: string;
  read_at: string | null;
  created_at: string;
  destination: string | null;
};

export function NotificationsBell() {
  const { user, loading } = useAuth();
  // Account changes remount: no old rows, open panel or pending mutation carries over.
  return !loading && user ? <AccountNotifications key={user.id} ownerId={user.id} /> : null;
}

function AccountNotifications({ ownerId }: { ownerId: string }) {
  const [items, setItems] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const live = useRef(false);
  const version = useRef(0);
  const writing = useRef(false);
  const firstItemRef = useRef<HTMLLIElement | null>(null);
  const focusLatest = useRef(false);

  const load = useCallback(async () => {
    if (!live.current) return;
    const current = ++version.current;
    try {
      const [list, count] = await Promise.all([
        supabase
          .from("notifications")
          .select("id,title,body,type,read_at,created_at,destination")
          .eq("user_id", ownerId)
          .order("created_at", { ascending: false })
          .limit(20),
        supabase
          .from("notifications")
          .select("id", { count: "exact", head: true })
          .eq("user_id", ownerId)
          .is("read_at", null),
      ]);
      if (!live.current || version.current !== current) return;
      if (list.error || count.error) throw new Error("notifications");
      setItems(list.data ?? []);
      setUnread(count.count ?? 0);
      setError("");
    } catch {
      if (live.current && version.current === current) setError("알림을 불러오지 못했어요.");
    } finally {
      if (live.current && version.current === current) setLoading(false);
    }
  }, [ownerId]);

  useEffect(() => {
    live.current = true;
    void load();
    // Re-query with the current session; never merge raw realtime or other-tab rows.
    const channel = supabase
      .channel(`notifications:${ownerId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${ownerId}` },
        () => {
          void load();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void load();
      });
    const refresh = () => {
      void load();
    };
    const focus = () => {
      focusLatest.current = true;
      setOpen(true);
      void load();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("notifications:focus-latest", focus);
    let broadcast: BroadcastChannel | null = null;
    try {
      broadcast = new BroadcastChannel("notifications-sync");
      broadcast.onmessage = (event) => {
        if (event.data?.type === "read" && event.data?.userId === ownerId) void load();
      };
    } catch {
      /* Focus and realtime refresh browsers without BroadcastChannel. */
    }
    return () => {
      live.current = false;
      void supabase.removeChannel(channel);
      broadcast?.close();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("notifications:focus-latest", focus);
    };
  }, [load, ownerId]);

  useEffect(() => {
    if (open && focusLatest.current && firstItemRef.current) {
      firstItemRef.current.focus();
      focusLatest.current = false;
    }
  }, [open, items]);

  const markRead = async (id?: string) => {
    if (writing.current || !live.current || (!id && unread === 0)) return;
    if (id && !items.some((item) => item.id === id && !item.read_at)) return;
    writing.current = true;
    setPending(true);
    ++version.current;
    try {
      let query = supabase
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("user_id", ownerId)
        .is("read_at", null);
      if (id) query = query.eq("id", id);
      const result = await query;
      if (!live.current) return;
      if (result.error) throw new Error("notifications");
      // Notify other tabs only after server commit, then read authoritative counts.
      try {
        const broadcast = new BroadcastChannel("notifications-sync");
        broadcast.postMessage({ type: "read", userId: ownerId, ...(id ? { ids: [id] } : {}) });
        broadcast.close();
      } catch {
        /* Realtime/focus fallback. */
      }
      await load();
    } catch {
      if (live.current) setError("읽음 처리에 실패했어요. 다시 시도해 주세요.");
    } finally {
      writing.current = false;
      if (live.current) setPending(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void load();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`알림${unread > 0 ? ` (읽지 않음 ${unread}개)` : ""}`}
          className="relative"
        >
          <Bell className="h-4 w-4" />
          {unread > 0 && (
            <span
              aria-hidden="true"
              className="absolute top-1 right-1 inline-flex h-2 w-2 rounded-full bg-destructive"
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-0">
        <div className="flex items-center justify-between px-3 py-2 border-b border-border/40">
          <span className="text-sm font-medium">알림</span>
          {unread > 0 && (
            <button
              disabled={pending}
              onClick={() => void markRead()}
              className="text-xs inline-flex items-center gap-1"
            >
              <Check className="h-3 w-3" /> 모두 읽음
            </button>
          )}
        </div>
        {error && (
          <div className="px-3 py-2">
            <p role="alert">{error}</p>
            <Button variant="outline" onClick={() => void load()}>
              다시 불러오기
            </Button>
          </div>
        )}
        <div className="max-h-80 overflow-auto">
          {loading ? (
            <p className="p-3" role="status">
              알림 불러오는 중
            </p>
          ) : items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm">새로운 알림이 없어요</p>
          ) : (
            <ul className="divide-y divide-border/40">
              {items.map((item, index) => {
                const destination = notificationDestination(item.destination);
                return (
                  <li
                    key={item.id}
                    ref={index === 0 ? firstItemRef : undefined}
                    tabIndex={-1}
                    className={cn(
                      "px-3 py-2 text-sm break-words outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      !item.read_at && "bg-accent/30",
                    )}
                  >
                    {destination ? (
                      <Link
                        to={destination}
                        preload={false}
                        className="font-medium underline"
                        onClick={() => void markRead(item.id)}
                      >
                        {item.title}
                      </Link>
                    ) : (
                      <p className="font-medium">{item.title}</p>
                    )}
                    {item.body && (
                      <p className="text-xs text-muted-foreground mt-0.5">{item.body}</p>
                    )}
                    <p className="text-[10px] text-muted-foreground mt-1">
                      {new Date(item.created_at).toLocaleString("ko-KR")}
                    </p>
                    {!item.read_at && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`${item.title} 읽음으로 표시`}
                        disabled={pending}
                        onClick={(event) => {
                          event.currentTarget.closest("li")?.focus({ preventScroll: true });
                          void markRead(item.id);
                        }}
                      >
                        읽음으로 표시
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
