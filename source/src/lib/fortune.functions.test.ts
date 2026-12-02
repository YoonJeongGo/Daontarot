import { expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  userId: "10000000-0000-4000-8000-000000000002",
  rpc: vi.fn(),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let parse = (data: unknown): unknown => data;
    const builder = {
      middleware: () => builder,
      inputValidator: (validate: typeof parse) => {
        parse = validate;
        return builder;
      },
      handler: (fn: (v: unknown) => unknown) => async (request: { data: unknown }) =>
        fn({
          data: parse(request.data),
          context: { userId: session.userId, supabase: { rpc: session.rpc } },
        }),
    };
    return builder;
  },
}));
import { fortuneSaveFn, fortuneDeleteFn } from "./fortune.functions";

it("rejects a different editor account before passing private input or a delete to the RPC", async () => {
  const expectedActorId = "10000000-0000-4000-8000-000000000001",
    requestId = "10000000-0000-4000-8000-000000000003";
  const input = {
    label: "",
    calendar: "solar",
    people: [{ birthDate: "2000-01-01", birthTime: null, sex: "unspecified" }],
    relationship: null,
    consent: true,
  } as const;
  await expect(
    fortuneSaveFn({
      data: {
        id: null,
        kind: "daily",
        input: { ...input, people: [...input.people] },
        revision: 0,
        requestId,
        expectedActorId,
      },
    }),
  ).rejects.toThrow("계정이 변경됐어요.");
  await expect(
    fortuneDeleteFn({ data: { id: requestId, revision: 1, requestId, expectedActorId } }),
  ).rejects.toThrow("계정이 변경됐어요.");
  expect(session.rpc).not.toHaveBeenCalled();
});
