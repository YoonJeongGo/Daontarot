import type { IntentReaction } from "./intents";
import type { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/intents.functions";

export function setIntentReaction(
  mutation: Pick<ReturnType<typeof useSupportMutation>, "run">,
  owner: string | null,
  payload: IntentReaction,
  updated: () => void,
) {
  if (!owner) return;
  void mutation.run(
    "intent-react",
    payload,
    (requestId) => api.intentReactFn({ data: { ...payload, requestId, expectedActorId: owner } }),
    updated,
  );
}
