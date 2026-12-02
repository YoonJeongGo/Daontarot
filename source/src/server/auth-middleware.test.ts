import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), getClaims: vi.fn(), createClient: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createMiddleware: () => ({ server: (handler: unknown) => handler }),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: mocks.request }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));

type Handler = (input: { next: ReturnType<typeof vi.fn> }) => Promise<unknown>;
let handler: Handler;
const callerClient = { auth: { getClaims: mocks.getClaims } };
beforeEach(async () => {
  vi.stubEnv("SUPABASE_URL", "https://auth.example.invalid");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable");
  mocks.createClient.mockReturnValue(callerClient);
  mocks.getClaims.mockResolvedValue({
    data: { claims: { sub: "synthetic-customer" } },
    error: null,
  });
  const module = await import("@/integrations/supabase/auth-middleware");
  handler = module.requireSupabaseAuth as unknown as Handler;
});

describe("T01 authenticated server function middleware (mock Auth claims)", () => {
  it.each([undefined, "Basic synthetic", "Bearer "])(
    "denies missing or malformed authorization: %s",
    async (authorization) => {
      mocks.request.mockReturnValue(
        new Request("https://app.example.invalid", {
          headers: authorization ? { Authorization: authorization } : {},
        }),
      );
      const next = vi.fn();
      await expect(handler({ next })).rejects.toMatchObject({ status: 401 });
      expect(next).not.toHaveBeenCalled();
      expect(mocks.createClient).not.toHaveBeenCalled();
    },
  );

  it.each([
    { data: null, error: { message: "invalid" } },
    { data: { claims: {} }, error: null },
  ])("rejects invalid claims or missing user identity", async (result) => {
    mocks.request.mockReturnValue(
      new Request("https://app.example.invalid", {
        headers: { Authorization: "Bearer synthetic-token" },
      }),
    );
    mocks.getClaims.mockResolvedValue(result);
    const next = vi.fn();
    await expect(handler({ next })).rejects.toMatchObject({ status: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it("passes the verified customer and original caller client, without a privileged client", async () => {
    mocks.request.mockReturnValue(
      new Request("https://app.example.invalid", {
        headers: { Authorization: "Bearer synthetic-token" },
      }),
    );
    const next = vi.fn().mockResolvedValue("guarded-result");
    expect(await handler({ next })).toBe("guarded-result");
    expect(next).toHaveBeenCalledWith({
      context: {
        userId: "synthetic-customer",
        claims: { sub: "synthetic-customer" },
        supabase: callerClient,
      },
    });
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://auth.example.invalid",
      "synthetic-publishable",
      expect.objectContaining({ global: { headers: { Authorization: "Bearer synthetic-token" } } }),
    );
  });
});
