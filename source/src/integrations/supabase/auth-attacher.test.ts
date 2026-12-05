import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createMiddleware: () => ({ client: (handler: unknown) => handler }),
}));
vi.mock("./client", () => ({ supabase: { auth: { getSession: mocks.session } } }));
import { attachSupabaseAuth } from "./auth-attacher";
import { publicServerFnFetch } from "./public-server-fn-fetch";

type Next = (input: { headers: Record<string, string> }) => Promise<{ result: unknown }>;
const call = attachSupabaseAuth as unknown as (input: {
  next: Next;
  fetch?: typeof publicServerFnFetch;
}) => Promise<unknown>;
beforeEach(() => {
  mocks.session.mockResolvedValue({ data: { session: { access_token: "synthetic-token" } } });
});

describe("server function raw HTTP failures at the client boundary", () => {
  it.each([401, 403, 500])(
    "rejects a raw %i result instead of passing it to typed UI",
    async (status) => {
      const failure = new Response("private error detail must not leak", { status });
      const next = vi.fn().mockResolvedValue({ result: failure });
      await expect(call({ next })).rejects.toThrow(
        status < 500 ? "다시 로그인" : "잠시 후 다시 시도",
      );
      expect(next).toHaveBeenCalledOnce();
      expect(next).toHaveBeenCalledWith({ headers: { Authorization: "Bearer synthetic-token" } });
      expect(failure.bodyUsed).toBe(false);
    },
  );
  it("normalizes a thrown HTTP failure without automatically retrying or signing out", async () => {
    const next = vi.fn().mockRejectedValue(new Response("private", { status: 401 }));
    await expect(call({ next })).rejects.toThrow("다시 로그인");
    expect(next).toHaveBeenCalledOnce();
  });
  it("preserves successful domain data and legitimate successful raw responses", async () => {
    for (const result of [{ summary: { averageRating: null } }, null, new Response("download")]) {
      const envelope = { result };
      await expect(call({ next: vi.fn().mockResolvedValue(envelope) })).resolves.toBe(envelope);
    }
  });
  it("keeps anonymous public requests and normal server errors unchanged", async () => {
    mocks.session.mockResolvedValue({ data: { session: null } });
    const error = new Error("application conflict");
    const next = vi.fn().mockRejectedValue(error);
    await expect(call({ next })).rejects.toBe(error);
    expect(next).toHaveBeenCalledWith({ headers: {} });
  });
  it("runs an explicitly public request without waiting for a session or sending authorization", async () => {
    mocks.session.mockReturnValueOnce(new Promise(() => {}));
    const envelope = { result: { items: [] } };
    const next = vi.fn().mockResolvedValue(envelope);
    const response = call({ next, fetch: publicServerFnFetch });
    expect(mocks.session).not.toHaveBeenCalled();
    await expect(response).resolves.toBe(envelope);
    expect(next).toHaveBeenCalledExactlyOnceWith({ headers: {} });
  });
});
