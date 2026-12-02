import { z } from "zod";

/** Isolated durable-ledger trial values. These are not an adopted operating policy. */
export const recoveryTrialPolicy = Object.freeze({
  version: "recovery-local-v2",
  requestTtlMs: 10 * 60_000,
  retentionMs: 60 * 60_000,
  windowMs: 15 * 60_000,
  perBrowser: 3,
  perAddress: 3,
  globalLimit: 20,
  capacity: 256,
  ownerLeaseMs: 15_000,
});
export const recoveryRequestSchema = z
  .object({
    email: z.string().trim().email().max(254),
    requestId: z.string().uuid(),
  })
  .strict();
export const recoveryCompleteSchema = z
  .object({
    requestId: z.string().uuid(),
    password: z.string().min(6).max(256),
  })
  .strict();
export type RecoveryRequestStatus = "accepted" | "disabled" | "failed" | "limited" | "invalid";
export type RecoveryStatus = "ready" | "expired" | "used" | "invalid" | "retry" | "uncertain";
export type RecoveryRequestResult = {
  status: RecoveryRequestStatus;
  delivery: "unconfirmed";
  policyVersion: string;
};
export function recoveryRequestMessage(status: RecoveryRequestStatus) {
  return {
    accepted:
      "요청을 접수했어요. 복구 가능한 이메일이라면 안내를 확인해 주세요. 전달 여부는 확인되지 않았어요.",
    disabled: "현재 이메일 복구를 이용할 수 없어요. 로그인 도움말이나 고객센터를 이용해 주세요.",
    failed: "복구 요청에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.",
    limited: "요청이 많아요. 잠시 후 다시 시도해 주세요.",
    invalid: "이메일과 요청 내용을 확인해 주세요.",
  }[status];
}
