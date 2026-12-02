import { expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  uid: "10000000-0000-4000-8000-000000000001",
  rpc: vi.fn(),
  auth: {},
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: local.auth }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (raw: unknown) => raw;
    const chain = {
      middleware: (list: unknown[]) => {
        expect(list).toEqual([local.auth]);
        return chain;
      },
      inputValidator: (parse: typeof validate) => {
        validate = parse;
        return chain;
      },
      handler: (handler: (value: unknown) => unknown) => (input: { data: unknown }) =>
        handler({
          data: validate(input.data),
          context: { userId: local.uid, supabase: { rpc: local.rpc } },
        }),
    };
    return chain;
  },
}));
import { saveMemberPreferencesFn } from "./member-settings.functions";

it("writes only the account whose preferences were opened and never forwards an owner to the RPC", async () => {
  const input = {
    bookingEmail: true,
    readingEmail: false,
    marketingEmail: false,
    expectedRevision: 2,
    requestId: "20000000-0000-4000-8000-000000000001",
  };
  await expect(async () =>
    saveMemberPreferencesFn({
      data: { ...input, expectedActor: "10000000-0000-4000-8000-000000000002" },
    }),
  ).rejects.toThrow("계정");
  expect(local.rpc).not.toHaveBeenCalled();
  local.rpc.mockResolvedValue({ data: { revision: 3 }, error: null });
  expect(await saveMemberPreferencesFn({ data: { ...input, expectedActor: local.uid } })).toEqual({
    revision: 3,
  });
  expect(local.rpc).toHaveBeenCalledExactlyOnceWith("member_save_preferences", {
    _booking_email: true,
    _reading_email: false,
    _marketing_email: false,
    _expected_revision: 2,
    _request_id: input.requestId,
  });
});
