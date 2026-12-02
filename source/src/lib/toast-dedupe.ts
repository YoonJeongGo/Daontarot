import { toast as sonnerToast } from "sonner";

// Only message methods share a stable dedupe id. Promise/custom/dismiss/history
// methods have different signatures and must retain the provider contract.
const idFor = (message: unknown): string => {
  const str = typeof message === "string" ? message : JSON.stringify(message ?? "");
  return `dedupe:${str}`;
};

type MessageToast = typeof sonnerToast.success;
const messageMethods = ["success", "error", "info", "warning", "message", "loading"] as const;
const wrapMethod =
  (fn: MessageToast): MessageToast =>
  (message, opts = {}) =>
    fn(message, { ...opts, id: opts.id ?? idFor(message) });

const callWrapper: typeof sonnerToast extends (...args: infer A) => infer R
  ? (...args: A) => R
  : never = (message, opts = {}) =>
  sonnerToast(message, { ...opts, id: opts.id ?? idFor(message) });

export const toast = Object.assign(callWrapper, sonnerToast);
for (const method of messageMethods) {
  if (typeof sonnerToast[method] === "function") {
    toast[method] = wrapMethod(sonnerToast[method].bind(sonnerToast));
  }
}

let installed = false;
/** Compatibility for message-method callers that still import sonner directly. */
export const installToastDedupe = () => {
  if (installed) return;
  installed = true;
  for (const method of messageMethods) {
    if (typeof sonnerToast[method] === "function") {
      sonnerToast[method] = wrapMethod(sonnerToast[method].bind(sonnerToast));
    }
  }
};
