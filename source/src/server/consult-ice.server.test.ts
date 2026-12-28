// @vitest-environment node
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleConsultIce } from "./consult-ice.server";

const actor = "20000000-0000-4000-8000-000000000002";
const booking = "10000000-0000-4000-8000-000000000001";
const call = "30000000-0000-4000-8000-000000000003";
const secret = "synthetic-server-only-key-never-forward";
const urls = [
  "turn:relay.example.invalid:3478?transport=udp",
  "turns:relay.example.invalid:5349?transport=tcp",
];
const project = "https://auth.example.invalid";
const key = "sb_publishable_synthetic";
const bearer = "Bearer synthetic-user-token";
const connected = { stage: "connected", callId: call, kind: "video", signals: ["private-signal"] };
const headers = {
  Authorization: bearer,
  "X-Consult-Actor": actor,
  "X-Consult-Booking": booking,
  "X-Consult-Call": call,
};
const transport = vi.fn<typeof fetch>();

function request(overrides: Record<string, string> = {}, method = "GET") {
  return handleConsultIce(
    new Request("https://app.example.invalid/api/public/consult/ice", {
      headers: { ...headers, ...overrides },
      method,
    }),
  );
}
async function denied(result: Response, status: number) {
  expect(result.status).toBe(status);
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(await result.json()).toEqual({ error: "ICE_UNAVAILABLE" });
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", project);
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("CALL_TURN_URLS", urls.join(", "));
  vi.stubEnv("CALL_TURN_SECRET", secret);
  transport.mockReset();
  vi.stubGlobal("fetch", transport);
});

describe("optional coturn credentials", () => {
  it.each(["audio", "video"])(
    "uses caller auth and a connected %s call before issuing a temporary REST credential",
    async (kind) => {
      transport
        .mockResolvedValueOnce(Response.json({ id: actor }))
        .mockResolvedValueOnce(Response.json({ ...connected, kind }));
      const start = Math.floor(Date.now() / 1000);
      const result = await request();
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toContain("no-store");
      const value = await result.json();
      const { username } = value.iceServers[0];
      const expiry = Number(username.split(":")[0]);
      expect(expiry).toBeGreaterThanOrEqual(start + 600);
      expect(expiry).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600);
      expect(value).toEqual({
        iceServers: [
          {
            urls,
            username,
            credential: createHmac("sha1", secret).update(username).digest("base64"),
          },
        ],
      });
      for (const privateValue of [actor, booking, call, bearer, key, secret, "private-signal"])
        expect(JSON.stringify(value)).not.toContain(privateValue);
      const sent = transport.mock.calls.map(([input, options]) => new Request(input, options));
      expect(sent.map((r) => r.url)).toEqual([
        project + "/auth/v1/user",
        project + "/rest/v1/rpc/consult_call",
      ]);
      for (const req of sent) {
        expect(req.headers.get("Authorization")).toBe(bearer);
        expect(req.headers.get("apikey")).toBe(key);
        expect(req.redirect).toBe("error");
        expect(req.cache).toBe("no-store");
      }
      expect(await sent[1].json()).toEqual({
        _actor: actor,
        _booking: booking,
        _action: "read",
        _call: call,
        _after: 2147483647,
      });
    },
  );
  it("requires same-origin requests, valid IDs and a user token before contacting Auth", async () => {
    await denied(await request({}, "POST"), 405);
    await denied(await request({ "sec-fetch-site": "cross-site" }), 403);
    await denied(await request({ Authorization: "" }), 401);
    for (const id of ["Actor", "Booking", "Call"])
      await denied(await request({ ["X-Consult-" + id]: "bad" }), 400);
    expect(transport).not.toHaveBeenCalled();
  });
  it("does not consult the database for invalid tokens or another user", async () => {
    transport.mockResolvedValueOnce(Response.json({ message: secret }, { status: 401 }));
    await denied(await request(), 401);
    transport.mockResolvedValueOnce(Response.json({ id: booking }));
    await denied(await request(), 403);
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ...connected, stage: "ringing" },
    { ...connected, stage: "idle" },
    { ...connected, callId: booking },
    { ...connected, kind: null },
  ])("rejects inactive, stale and malformed calls %#", async (state) => {
    transport
      .mockResolvedValueOnce(Response.json({ id: actor }))
      .mockResolvedValueOnce(Response.json(state));
    await denied(await request(), 403);
  });
  it("does not reflect booking denial details or issue a credential on RPC errors", async () => {
    transport
      .mockResolvedValueOnce(Response.json({ id: actor }))
      .mockResolvedValueOnce(Response.json({ code: "42501", message: secret }, { status: 403 }));
    await denied(await request(), 403);
  });
  it.each([
    ["CALL_TURN_SECRET", ""],
    ["CALL_TURN_URLS", ""],
    ["CALL_TURN_URLS", "turn:user:pass@host"],
    ["CALL_TURN_URLS", "turn:host:65536"],
    ["CALL_TURN_URLS", "turn:host?transport=tcp&key=secret"],
    ["CALL_TURN_URLS", "stun:host:3478"],
    ["SUPABASE_PUBLISHABLE_KEY", "sb_secret_synthetic"],
  ])("fails closed for missing or unsafe server configuration %#", async (name, value) => {
    vi.stubEnv(name, value);
    await denied(await request(), 503);
    expect(transport).not.toHaveBeenCalled();
  });
});
