let stopActiveSession: (() => Promise<void>) | null = null;

/** Contains no token or account data; one active tracker per browser document. */
export function registerPresenceStop(stop: () => Promise<void>) {
  stopActiveSession = stop;
  return () => {
    if (stopActiveSession === stop) stopActiveSession = null;
  };
}

/** End while the auth token still exists; a network outage never traps logout. */
export async function stopCurrentTarotistPresence() {
  const stop = stopActiveSession;
  if (!stop) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stop().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1500);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
