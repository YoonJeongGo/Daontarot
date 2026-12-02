import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * 앱 전역 "애니메이션 줄이기" 설정.
 *
 * - OS 의 `prefers-reduced-motion: reduce` 를 그대로 존중하고,
 * - 사용자가 앱 설정에서 수동으로 켤 수도 있다(수동 ON 이면 OS 설정과 무관하게 감소).
 *
 * 실제 적용은 `<html data-reduce-motion="true">` 속성으로 이뤄지며,
 * styles.css 의 motion-safe / motion-reduce 변형이 이 속성을 함께 본다.
 */

export const REDUCE_MOTION_KEY = "app:reduce-motion";

const listeners = new Set<() => void>();
let manual = false;

function readStored(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(REDUCE_MOTION_KEY) === "1";
  } catch {
    return false;
  }
}

function emit() {
  for (const l of listeners) l();
}

function applyAttribute() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (manual) root.setAttribute("data-reduce-motion", "true");
  else root.removeAttribute("data-reduce-motion");
}

let initialized = false;
export function initMotionPreference() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  manual = readStored();
  applyAttribute();
}

export function setManualReduceMotion(value: boolean) {
  manual = value;
  try {
    window.localStorage.setItem(REDUCE_MOTION_KEY, value ? "1" : "0");
  } catch {
    /* 저장 불가 환경에서는 세션 내 값만 유지 */
  }
  applyAttribute();
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot() {
  return manual;
}

function getServerSnapshot() {
  return false;
}

/** 사용자가 앱 설정에서 직접 켠 값(OS 설정 제외). */
export function useManualReduceMotion() {
  useEffect(() => initMotionPreference(), []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** OS 의 prefers-reduced-motion 값. */
export function useSystemReduceMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

/** 실제로 애니메이션을 줄여야 하는지(수동 토글 OR OS 설정). */
export function useReducedMotion() {
  const manualValue = useManualReduceMotion();
  const system = useSystemReduceMotion();
  return manualValue || system;
}

/** React 밖(이벤트 핸들러 등)에서 즉시 판정이 필요할 때. */
export function isReducedMotion() {
  if (typeof window === "undefined") return false;
  initMotionPreference();
  return manual || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
