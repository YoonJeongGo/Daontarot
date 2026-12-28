import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { InquiryMessage } from "./inquiry-chat";

/** The conversation owns the visible viewport; it never shares space with the site tab bar. */
export function useInquiryViewport(): CSSProperties {
  const [viewport, setViewport] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const update = () => {
      const visible = window.visualViewport;
      // A pinch zoom should retain the browser's own panning rather than shrinking the UI again.
      if (visible && visible.scale !== 1) return;
      setViewport({ height: visible?.height ?? window.innerHeight, top: visible?.offsetTop ?? 0 });
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, []);
  return { height: viewport?.height ?? "100dvh", top: viewport?.top ?? 0 };
}

const bottomDistance = (element: HTMLElement) =>
  element.scrollHeight - element.clientHeight - element.scrollTop;

/** Preserve the reading position when older pages or incoming messages are added. */
export function useInquiryScroll(messages: InquiryMessage[], markRead: (sequence: number) => void) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const observedSize = useRef<{ width: number; height: number } | null>(null);
  const previous = useRef<{ first: number; last: number } | null>(null);
  const anchor = useRef<{ sequence: string; offset: number } | null>(null);
  const current = useRef({ messages, markRead });
  current.current = { messages, markRead };
  const [newMessages, setNewMessages] = useState(0);
  const [atLatest, setAtLatest] = useState(true);
  const hasMessages = messages.length > 0;

  const acknowledge = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    const last = current.current.messages.at(-1)?.seq;
    if (last) current.current.markRead(last);
  }, []);
  const captureAnchor = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top;
    const firstVisible = [...viewport.querySelectorAll<HTMLElement>("[data-inquiry-seq]")].find(
      (element) => element.getBoundingClientRect().bottom > top,
    );
    anchor.current = firstVisible
      ? {
          sequence: firstVisible.dataset.inquirySeq!,
          offset: firstVisible.getBoundingClientRect().top - top,
        }
      : null;
  }, []);
  const jumpToLatest = useCallback(() => {
    const viewport = viewportRef.current;
    following.current = true;
    setAtLatest(true);
    setNewMessages(0);
    if (viewport) viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    captureAnchor();
    acknowledge();
  }, [acknowledge, captureAnchor]);
  const onScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    // A resize can clamp scrollTop before ResizeObserver runs. Keep following in that case.
    const size = observedSize.current;
    if (
      following.current &&
      size &&
      (size.width !== viewport.clientWidth || size.height !== viewport.clientHeight)
    )
      return;
    following.current = bottomDistance(viewport) <= 48;
    setAtLatest(following.current);
    captureAnchor();
    if (following.current) {
      setNewMessages(0);
      acknowledge();
    }
  }, [acknowledge, captureAnchor]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !messages.length) return;
    const first = messages[0].seq;
    const last = messages.at(-1)!.seq;
    const old = previous.current;
    const unread = !old && viewport.querySelector<HTMLElement>("[data-inquiry-unread]");
    if (unread && viewport.clientHeight > 0) {
      const top = unread.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      viewport.scrollTop = Math.max(0, viewport.scrollTop + top - 8);
      if (bottomDistance(viewport) <= 48) jumpToLatest();
      else {
        following.current = false;
        setAtLatest(false);
        captureAnchor();
      }
    } else if (!old || following.current) {
      jumpToLatest();
    } else {
      if (first < old.first && anchor.current) {
        const retained = viewport.querySelector<HTMLElement>(
          `[data-inquiry-seq="${anchor.current.sequence}"]`,
        );
        if (retained) {
          const offset =
            retained.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          viewport.scrollTop += offset - anchor.current.offset;
        }
      }
      if (last > old.last)
        setNewMessages(
          (count) => count + messages.filter((m) => !m.mine && m.seq > old.last).length,
        );
      captureAnchor();
    }
    previous.current = { first, last };
  }, [messages, jumpToLatest, captureAnchor]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const resized = () => {
      if (!viewport) return;
      observedSize.current = { width: viewport.clientWidth, height: viewport.clientHeight };
      // Closing the keyboard may reveal the entire history without firing a scroll event.
      if (following.current || bottomDistance(viewport) <= 1) jumpToLatest();
    };
    const visible = () => {
      if (following.current) acknowledge();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    if (viewport) observer?.observe(viewport);
    document.addEventListener("visibilitychange", visible);
    return () => {
      observedSize.current = null;
      observer?.disconnect();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [acknowledge, jumpToLatest, hasMessages]);

  return { viewportRef, onScroll, jumpToLatest, captureAnchor, newMessages, atLatest };
}
