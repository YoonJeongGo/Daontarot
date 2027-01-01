const localEvent = "daon:community-changed";
const channelName = "daon-community";

// One channel per tab. BroadcastChannel excludes the sender instance, but a
// separate channel per component would also echo this tab's own notification.
let shared: BroadcastChannel | null = null;
let readers = 0;

function notifyLocalReaders() {
  window.dispatchEvent(new Event(localEvent));
}

export function subscribeCommunityChanges(reload: () => void) {
  if (!shared && typeof window.BroadcastChannel === "function") {
    shared = new BroadcastChannel(channelName);
    shared.onmessage = (event) => {
      if (event.data === "changed") notifyLocalReaders();
    };
  }
  readers += 1;
  window.addEventListener(localEvent, reload);
  return () => {
    window.removeEventListener(localEvent, reload);
    readers -= 1;
    if (readers === 0) {
      shared?.close();
      shared = null;
    }
  };
}

export function announceCommunityChange() {
  notifyLocalReaders();
  if (shared) {
    shared.postMessage("changed");
  } else if (typeof window.BroadcastChannel === "function") {
    // A write-only screen must still notify other tabs.
    const sender = new BroadcastChannel(channelName);
    try {
      sender.postMessage("changed");
    } finally {
      sender.close();
    }
  }
}

/** Also refresh the initiating reader if it disabled event subscriptions. */
export function refreshCommunity(reload: () => void) {
  announceCommunityChange();
  reload();
}
