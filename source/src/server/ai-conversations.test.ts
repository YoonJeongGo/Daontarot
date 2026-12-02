import { createHmac, createHash, webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  productionAiDependencies,
  runAiConversation,
  signAiCompletion,
  type AiDependencies,
} from "./ai-conversations";
const userId = "10000000-0000-4000-8000-000000000001",
  roomId = "20000000-0000-4000-8000-000000000001",
  requestId = "30000000-0000-4000-8000-000000000001";
const input = { roomId, requestId, revision: 1, body: "합성 입력" },
  secret = "ab".repeat(32),
  hash = "cd".repeat(32);
const generated = {
  text: "단위검사 전용 응답",
  model: "unit-adapter",
  inputTokens: 10,
  outputTokens: 5,
};
const rpc = vi.fn(),
  generate = vi.fn(),
  fetchSpy = vi.fn();
const context = { userId, supabase: { rpc } };
const deps: AiDependencies = { adapter: { generate }, proofSecret: secret, timeoutMs: 30 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", fetchSpy);
  generate.mockResolvedValue(generated);
  rpc.mockImplementation(async (name: string) => ({
    error: null,
    data:
      name === "ai_turn_status"
        ? { status: "missing" }
        : name === "ai_claim_turn"
          ? {
              status: "claimed",
              persona: "mind",
              promptHash: hash,
              history: [{ role: "user", content: input.body }],
            }
          : { status: "completed", reply: generated.text },
  }));
});
describe("AI adapter contract (unit mock only; no provider network)", () => {
  it("defaults to unavailable regardless of legacy provider environment and writes no turn", async () => {
    vi.stubEnv("LOVABLE_API_KEY", "unit-not-a-real-key");
    expect(productionAiDependencies()).toEqual({ adapter: null, proofSecret: null });
    await expect(runAiConversation(input, context)).rejects.toThrow("AI_UNAVAILABLE");
    expect(rpc.mock.calls.map((x) => x[0])).toEqual(["ai_turn_status"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("returns completed or pending requests without calling the adapter again", async () => {
    for (const status of ["completed", "running", "unknown", "failed", "cancelled"]) {
      rpc.mockResolvedValueOnce({
        error: null,
        data: { status, promptHash: createHash("sha256").update(input.body).digest("hex") },
      });
      expect((await runAiConversation(input, context, deps)).status).toBe(status);
    }
    expect(generate).not.toHaveBeenCalled();
  });
  it("keeps user content separate from system persona, signs the actual reply and calls once", async () => {
    expect((await runAiConversation(input, context, deps)).status).toBe("completed");
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({
      persona: "mind",
      messages: [{ role: "user", content: input.body }],
      requestId,
    });
    expect(generate.mock.calls[0][0].system).toContain("AI 대화");
    const complete = rpc.mock.calls.find((x) => x[0] === "ai_complete_turn")![1];
    const canonical = [
      "v1",
      userId,
      roomId,
      requestId,
      hash,
      createHash("sha256").update(generated.text).digest("hex"),
      generated.model,
      "10",
      "5",
    ].join("\n");
    expect(complete._signature).toBe(
      createHmac("sha256", Buffer.from(secret, "hex")).update(canonical).digest("hex"),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("persists a successful response at most twice after a lost save response without provider replay", async () => {
    let reads = 0,
      saves = 0;
    rpc.mockImplementation(async (name: string) => {
      if (name === "ai_turn_status")
        return { error: null, data: { status: ++reads === 1 ? "missing" : "running" } };
      if (name === "ai_claim_turn")
        return {
          error: null,
          data: { status: "claimed", persona: "daily", history: [], promptHash: hash },
        };
      if (name === "ai_complete_turn" && ++saves === 1)
        throw new Error("synthetic save response lost");
      return { error: null, data: { status: "completed", reply: generated.text } };
    });
    expect((await runAiConversation(input, context, deps)).status).toBe("completed");
    expect(saves).toBe(2);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("marks timeout without fake response, repeated calls use status instead of a second generation", async () => {
    generate.mockImplementation(() => new Promise(() => {}));
    await expect(runAiConversation(input, context, deps)).rejects.toThrow("AI_TIMEOUT");
    expect(generate.mock.calls[0][0].signal.aborted).toBe(true);
    expect(rpc.mock.calls.some((x) => x[0] === "ai_complete_turn")).toBe(false);
    expect(rpc).toHaveBeenCalledWith("ai_end_turn", {
      _room_id: roomId,
      _request_id: requestId,
      _reason: "timeout",
    });
    rpc.mockResolvedValueOnce({
      error: null,
      data: { status: "failed", promptHash: createHash("sha256").update(input.body).digest("hex") },
    });
    await runAiConversation(input, context, deps);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid output and never stores adapter internals", async () => {
    generate.mockResolvedValue({ ...generated, text: "" });
    await expect(runAiConversation(input, context, deps)).rejects.toThrow("AI_PROVIDER_FAILED");
    expect(rpc.mock.calls.some((x) => x[0] === "ai_complete_turn")).toBe(false);
    await expect(
      signAiCompletion("bad", { userId, roomId, requestId, promptHash: hash, ...generated }),
    ).rejects.toThrow("AI_UNAVAILABLE");
  });
});
