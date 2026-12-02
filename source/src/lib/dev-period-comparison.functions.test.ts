import { describe, expect, it, vi } from "vitest";

const adminRead = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("No privileged data in a public harness");
  }),
);
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ handler: (handler: () => unknown) => handler }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: adminRead } }));
import { getDevPeriodComparisonData } from "./dev-period-comparison.functions";

describe("development comparison harness data isolation", () => {
  it.each(["development", "production"])("never reads privileged records in %s", async (mode) => {
    vi.stubEnv("NODE_ENV", mode);
    const invoke = getDevPeriodComparisonData as unknown as () => Promise<unknown>;
    await expect(invoke()).resolves.toEqual({ available: false, since: "", payload: "[[],[]]" });
    expect(adminRead).not.toHaveBeenCalled();
  });
});
