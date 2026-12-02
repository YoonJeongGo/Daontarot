import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  createUser: vi.fn(),
  getUserById: vi.fn(),
  listUsers: vi.fn(),
  generateLink: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: mocks.from,
    auth: {
      admin: {
        createUser: mocks.createUser,
        getUserById: mocks.getUserById,
        listUsers: mocks.listUsers,
        generateLink: mocks.generateLink,
      },
    },
  },
}));

type Handler = (input: { request: Request }) => Promise<Response>;
type RouteShape = { options: { server: { handlers: { GET: Handler } } } };
const origin = "https://app.example.invalid";
const authOrigin = "https://auth.example.invalid";
const boundUserId = "11111111-1111-4111-8111-111111111111";
const anotherUserId = "22222222-2222-4222-8222-222222222222";
const storedEmail = "existing@example.invalid";
const secretFixture = "SYNTHETIC-PRIVATE-TOKEN-DO-NOT-LOG";
const stateRows = new Map<string, { browser: string; path: string; expires: number }>();
let profile: { user_id: string; avatar_url: string | null } | null;
let metadata: Record<string, unknown>;
let providerEmail: string | undefined;
let providerImage: unknown;
let beforeProfileUpdate: (() => void) | undefined;
let verifiedEmail: boolean;
let profileReadError: boolean;
let profileWriteRows: { user_id: string }[];
let fetchMock: ReturnType<typeof vi.fn>;
let errorInsert: Mock<(payload: unknown) => void>;
let profileUpdate: Mock<(payload: unknown) => void>;
let start: Handler;
let callback: Handler;

beforeEach(async () => {
  vi.stubEnv("KAKAO_REST_API_KEY", "synthetic-client");
  vi.stubEnv("KAKAO_CLIENT_SECRET", "synthetic-client-secret");
  vi.stubEnv("KAKAO_OAUTH_ORIGIN", origin);
  vi.stubEnv("SUPABASE_URL", authOrigin);
  stateRows.clear();
  profile = { user_id: boundUserId, avatar_url: null };
  metadata = { kakao_id: "12345" };
  providerEmail = "changed@example.invalid";
  providerImage = undefined;
  beforeProfileUpdate = undefined;
  verifiedEmail = true;
  profileReadError = false;
  profileWriteRows = [{ user_id: boundUserId }];
  errorInsert = vi.fn();
  profileUpdate = vi.fn();
  mocks.rpc.mockImplementation(async (name, args) => {
    if (name === "begin_kakao_oauth") {
      stateRows.set(args.p_state_hash, {
        browser: args.p_browser_hash,
        path: args.p_redirect_path,
        expires: Date.now() + 600_000,
      });
      return { data: null, error: null };
    }
    if (name === "consume_kakao_oauth") {
      const row = stateRows.get(args.p_state_hash);
      if (!row || row.browser !== args.p_browser_hash || row.expires <= Date.now()) {
        return { data: null, error: null };
      }
      stateRows.delete(args.p_state_hash);
      return { data: row.path, error: null };
    }
    throw new Error("Unexpected RPC in isolated OAuth test");
  });
  mocks.from.mockImplementation((table: string) => {
    let write = false;
    const result = () => ({
      data:
        table === "profiles"
          ? write
            ? profileWriteRows
            : profile
          : { id: "synthetic-error-reference" },
      error: profileReadError ? { message: secretFixture } : null,
    });
    const builder = {
      select: vi.fn(() => builder),
      eq: vi.fn(() => builder),
      update: vi.fn((payload) => {
        write = true;
        beforeProfileUpdate?.();
        profileUpdate(payload);
        if (profile && Object.hasOwn(payload, "avatar_url")) {
          profile.avatar_url = payload.avatar_url;
        }
        return builder;
      }),
      insert: vi.fn((payload) => {
        errorInsert(payload);
        return builder;
      }),
      maybeSingle: vi.fn(async () => result()),
      then: (resolve: (value: ReturnType<typeof result>) => unknown) =>
        Promise.resolve(result()).then(resolve),
    };
    return builder;
  });
  mocks.getUserById.mockImplementation(async () => ({
    data: {
      user: { id: boundUserId, email: storedEmail, app_metadata: metadata },
    },
    error: null,
  }));
  mocks.createUser.mockImplementation(async (input) => {
    // The actual handle_new_user trigger creates a profile without an avatar;
    // provider user_metadata is not a verified Storage upload.
    profile = { user_id: boundUserId, avatar_url: null };
    return {
      data: {
        user: {
          id: boundUserId,
          email: input.email,
          app_metadata: input.app_metadata,
        },
      },
      error: null,
    };
  });
  mocks.listUsers.mockResolvedValue({
    data: { users: [{ id: anotherUserId, email: providerEmail }] },
    error: null,
  });
  mocks.generateLink.mockResolvedValue({
    data: {
      user: { id: boundUserId },
      properties: {
        action_link: `${authOrigin}/auth/v1/verify?type=magiclink&token=synthetic`,
      },
    },
    error: null,
  });
  fetchMock = vi.fn(async (input) => {
    if (String(input).includes("/oauth/token")) {
      return Response.json({ access_token: secretFixture });
    }
    return Response.json({
      id: 12345,
      kakao_account: {
        email: providerEmail,
        is_email_valid: verifiedEmail,
        is_email_verified: verifiedEmail,
        profile: { nickname: "합성 테스트", profile_image_url: providerImage },
      },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const startModule = await import("@/routes/api/public/auth.kakao.start");
  const callbackModule = await import("@/routes/api/public/auth.kakao.callback");
  start = (startModule.Route as unknown as RouteShape).options.server.handlers.GET;
  callback = (callbackModule.Route as unknown as RouteShape).options.server.handlers.GET;
});

async function begin(path?: string) {
  const url = new URL(`${origin}/api/public/auth/kakao/start`);
  if (path) url.searchParams.set("redirectTo", path);
  const response = await start({ request: new Request(url) });
  const location = new URL(response.headers.get("location")!);
  return {
    response,
    state: location.searchParams.get("state")!,
    cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
  };
}

function finish(state: string | null, cookie?: string, query = "code=synthetic-code") {
  const url = new URL(`${origin}/api/public/auth/kakao/callback?${query}`);
  if (state !== null) url.searchParams.append("state", state);
  return callback({
    request: new Request(url, { headers: cookie ? { Cookie: cookie } : {} }),
  });
}

function expectError(response: Response, code: string) {
  const location = new URL(response.headers.get("location")!);
  expect(location.origin).toBe(origin);
  expect(location.pathname).toBe("/login");
  expect(location.searchParams.get("kakao_error")).toBe(code);
}

describe("Kakao OAuth browser-bound state and identity (mock only)", () => {
  it("requests the official QR page and still requires the original PC browser cookie", async () => {
    const response = await start({
      request: new Request(`${origin}/api/public/auth/kakao/start?flow=qr`),
    });
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://kauth.kakao.com");
    expect(location.searchParams.get("prompt")).toBe("qr_login");
    const state = location.searchParams.get("state")!;
    expect(state).toMatch(/^[a-f0-9]{64}$/);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Lax; Secure");
    expectError(await finish(state), "invalid_state");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(["flow=other", "flow=qr&flow=qr"])(
    "rejects unapproved/duplicate QR mode: %s",
    async (query) => {
      const response = await start({
        request: new Request(`${origin}/api/public/auth/kakao/start?${query}`),
      });
      expectError(response, "invalid_state");
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );
  it("issues a unique opaque state and secure browser cookie even without redirectTo", async () => {
    const first = await begin();
    const second = await begin();
    expect(first.state).toMatch(/^[a-f0-9]{64}$/);
    expect(second.state).not.toBe(first.state);
    expect(first.response.headers.get("set-cookie")).toMatch(/HttpOnly/);
    expect(first.response.headers.get("set-cookie")).toMatch(/SameSite=Lax/);
    expect(first.response.headers.get("set-cookie")).toMatch(/Secure/);
    expect(first.cookie).toMatch(/^__Host-daon_kakao_browser=/);
    expect(first.cookie).not.toContain(first.state);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it.each([
    "https://evil.invalid/",
    "//evil.invalid/",
    "/api/public/auth/kakao/start",
    "/dev/test",
  ])("rejects a non-allowlisted post-login destination: %s", async (path) => {
    const { response } = await begin(path);
    expectError(response, "invalid_state");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a missing state before contacting Kakao or creating a session", async () => {
    expectError(await finish(null), "invalid_state");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.generateLink).not.toHaveBeenCalled();
  });

  it.each(["missing", "mismatch"])("rejects a %s browser binding", async (kind) => {
    const first = await begin();
    const second = await begin();
    expectError(
      await finish(first.state, kind === "missing" ? undefined : second.cookie),
      "invalid_state",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an expired request and does not exchange its authorization code", async () => {
    const flow = await begin();
    for (const row of stateRows.values()) row.expires = Date.now() - 1;
    expectError(await finish(flow.state, flow.cookie), "invalid_state");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("consumes state once, keeps the allowlisted destination, and clears the browser cookie", async () => {
    const flow = await begin("/checkout?bookingId=synthetic-booking");
    const success = await finish(flow.state, flow.cookie);
    expect(success.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
    expect(success.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.generateLink).toHaveBeenCalledWith({
      type: "magiclink",
      email: storedEmail,
      options: { redirectTo: `${origin}/checkout?bookingId=synthetic-booking` },
    });
    const requestCount = fetchMock.mock.calls.length;
    expectError(await finish(flow.state, flow.cookie), "invalid_state");
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  });

  it.each([undefined, "changed@example.invalid"])(
    "uses the bound Auth user even when provider email is absent or changed: %s",
    async (email) => {
      providerEmail = email;
      const flow = await begin();
      const result = await finish(flow.state, flow.cookie);
      expect(result.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
      expect(mocks.generateLink).toHaveBeenCalledWith(
        expect.objectContaining({ email: storedEmail }),
      );
      expect(mocks.createUser).not.toHaveBeenCalled();
      expect(mocks.listUsers).not.toHaveBeenCalled();
    },
  );

  it.each([{}, { kakao_id: "different-provider-id" }])(
    "does not trust a writable profile or legacy user_metadata as an account identity: %j",
    async (value) => {
      metadata = value;
      const flow = await begin();
      expectError(await finish(flow.state, flow.cookie), "account_link_review_required");
      expect(profileUpdate).not.toHaveBeenCalled();
      expect(mocks.generateLink).not.toHaveBeenCalled();
    },
  );

  it("never falls back to another account with the same provider email", async () => {
    profile = null;
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: { message: secretFixture } });
    const flow = await begin();
    expectError(await finish(flow.state, flow.cookie), "create_user_failed");
    expect(mocks.listUsers).not.toHaveBeenCalled();
    expect(mocks.generateLink).not.toHaveBeenCalled();
  });

  it("creates new identity from Kakao ID and never confirms an unverified provider email", async () => {
    profile = null;
    verifiedEmail = false;
    const flow = await begin();
    const result = await finish(flow.state, flow.cookie);
    expect(result.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
    expect(mocks.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "kakao_12345@users.invalid",
        app_metadata: { kakao_id: "12345" },
      }),
    );
    expect(JSON.stringify(mocks.createUser.mock.calls)).not.toContain(providerEmail);
  });

  it.each([
    {
      name: "changed provider photo with a custom upload",
      saved: `${boundUserId}/avatar-owned.png`,
      incoming: "https://provider.example.invalid/changed.jpg",
    },
    {
      name: "changed provider photo with a legacy provider URL",
      saved: "https://provider.example.invalid/old.jpg",
      incoming: "https://provider.example.invalid/changed.jpg",
    },
    {
      name: "unchanged legacy provider photo",
      saved: "https://provider.example.invalid/same.jpg",
      incoming: "https://provider.example.invalid/same.jpg",
    },
    {
      name: "missing provider photo",
      saved: `${boundUserId}/avatar-owned.png`,
      incoming: undefined,
    },
    { name: "null provider photo", saved: `${boundUserId}/avatar-owned.png`, incoming: null },
    {
      name: "invalid provider photo",
      saved: `${boundUserId}/avatar-owned.png`,
      incoming: "javascript:alert(1)",
    },
    {
      name: "non-string provider photo",
      saved: `${boundUserId}/avatar-owned.png`,
      incoming: { url: "invalid" },
    },
    {
      name: "existing profile without a photo",
      saved: null,
      incoming: "https://provider.example.invalid/new.jpg",
    },
  ])("preserves the stored photo and completes bound login: $name", async ({ saved, incoming }) => {
    profile = { user_id: boundUserId, avatar_url: saved };
    providerImage = incoming;
    const flow = await begin("/mypage");
    const response = await finish(flow.state, flow.cookie);

    expect(response.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
    expect(profile).toEqual({ user_id: boundUserId, avatar_url: saved });
    expect(profileUpdate).toHaveBeenCalledOnce();
    expect(profileUpdate).toHaveBeenCalledWith({
      kakao_id: "12345",
      nickname: "합성 테스트",
      display_name: "합성 테스트",
    });
    expect(mocks.generateLink).toHaveBeenCalledWith(
      expect.objectContaining({ email: storedEmail }),
    );
  });

  it("does not overwrite a verified upload completed after the identity lookup", async () => {
    const concurrentAvatar = `${boundUserId}/avatar-uploaded-during-login.webp`;
    profile = { user_id: boundUserId, avatar_url: "https://provider.example.invalid/old.jpg" };
    providerImage = "https://provider.example.invalid/changed.jpg";
    beforeProfileUpdate = () => {
      if (profile) profile.avatar_url = concurrentAvatar;
    };
    const flow = await begin();
    const response = await finish(flow.state, flow.cookie);

    expect(response.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
    expect(profile).toEqual({ user_id: boundUserId, avatar_url: concurrentAvatar });
    expect(profileUpdate.mock.calls[0][0]).not.toHaveProperty("avatar_url");
  });

  it("completes new-user login without promoting provider metadata into a stored avatar", async () => {
    profile = null;
    providerImage = "https://provider.example.invalid/new-account.jpg";
    const flow = await begin();
    const response = await finish(flow.state, flow.cookie);

    expect(response.headers.get("location")).toContain(`${authOrigin}/auth/v1/verify?`);
    expect(mocks.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        app_metadata: { kakao_id: "12345" },
        user_metadata: expect.objectContaining({ avatar_url: providerImage }),
      }),
    );
    expect(profile).toEqual({ user_id: boundUserId, avatar_url: null });
    expect(profileUpdate.mock.calls[0][0]).not.toHaveProperty("avatar_url");
  });

  it("fails closed on profile read errors and zero-row profile writes", async () => {
    profileReadError = true;
    const first = await begin();
    expectError(await finish(first.state, first.cookie), "account_lookup_failed");
    expect(mocks.createUser).not.toHaveBeenCalled();
    profileReadError = false;
    profileWriteRows = [];
    const second = await begin();
    expectError(await finish(second.state, second.cookie), "profile_update_failed");
    expect(mocks.generateLink).not.toHaveBeenCalled();
  });

  it("rejects a generated magic link for a different account", async () => {
    mocks.generateLink.mockResolvedValue({
      data: {
        user: { id: anotherUserId },
        properties: { action_link: `${authOrigin}/auth/v1/verify?token=synthetic` },
      },
      error: null,
    });
    const flow = await begin();
    expectError(await finish(flow.state, flow.cookie), "magiclink_failed");
  });

  it("records only bounded safe error codes, never provider bodies, tokens, emails or request headers", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response(`${secretFixture} ${storedEmail}`, { status: 400 }));
    const flow = await begin();
    expectError(await finish(flow.state, flow.cookie), "token_exchange_failed");
    const logged = JSON.stringify([consoleError.mock.calls, errorInsert.mock.calls]);
    expect(logged).not.toContain(secretFixture);
    expect(logged).not.toContain(storedEmail);
    expect(logged).not.toContain("synthetic-code");
    consoleError.mockRestore();
  });

  it("fails closed when no durable state store is available", async () => {
    mocks.rpc.mockRejectedValue(new Error(secretFixture));
    const { response } = await begin();
    expectError(response, "oauth_unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["", "http://remote.example.invalid", "https://other.example.invalid"])(
    "rejects missing, insecure or mismatched configured origin: %s",
    async (configured) => {
      vi.stubEnv("KAKAO_OAUTH_ORIGIN", configured);
      const response = await start({
        request: new Request(`${origin}/api/public/auth/kakao/start`),
      });
      expect(response.headers.get("location")).toBe(
        "/login?kakao_error=oauth_unavailable&kakao_stage=config",
      );
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it("rejects duplicate state values and duplicate browser cookies before token exchange", async () => {
    const flow = await begin();
    expectError(await finish(flow.state, `${flow.cookie}; ${flow.cookie}`), "invalid_state");
    expectError(
      await finish(flow.state, flow.cookie, `code=synthetic-code&state=${flow.state}`),
      "invalid_state",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("consumes cancelled requests without reflecting raw provider error descriptions", async () => {
    const flow = await begin();
    const response = await finish(
      flow.state,
      flow.cookie,
      `error=access_denied&error_description=${secretFixture}`,
    );
    expectError(response, "missing_code");
    expect(response.headers.get("location")).not.toContain(secretFixture);
    expect(fetchMock).not.toHaveBeenCalled();
    expectError(await finish(flow.state, flow.cookie), "invalid_state");
  });

  it("returns a safe error on a timed out provider request and does not reuse its state", async () => {
    fetchMock.mockRejectedValue(new DOMException(secretFixture, "TimeoutError"));
    const flow = await begin();
    expectError(await finish(flow.state, flow.cookie), "oauth_request_failed");
    expectError(await finish(flow.state, flow.cookie), "invalid_state");
    expect(mocks.generateLink).not.toHaveBeenCalled();
  });

  it("rejects session links outside the configured Auth server", async () => {
    mocks.generateLink.mockResolvedValue({
      data: {
        user: { id: boundUserId },
        properties: { action_link: "https://evil.invalid/auth/v1/verify?token=synthetic" },
      },
      error: null,
    });
    const flow = await begin();
    expectError(await finish(flow.state, flow.cookie), "magiclink_failed");
  });
});
