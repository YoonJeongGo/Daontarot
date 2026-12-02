import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<
    (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
  >(),
  insert: vi.fn(),
  client: vi.fn(),
  claims: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (input: unknown) => unknown;
    const chain = {
      middleware: () => chain,
      inputValidator: (validator: typeof validate) => {
        validate = validator;
        return chain;
      },
      handler: (fn: (input: unknown) => unknown) => (input: { data: unknown }) =>
        fn({
          data: validate(input.data),
          context: {
            supabase: { rpc: mocks.rpc, from: mocks.insert },
            userId: "synthetic-customer",
          },
        }),
    };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@lovable.dev/mcp-js", () => ({ defineTool: (definition: unknown) => definition }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.client }));
const requestId = "50000000-0000-4000-8000-000000000001";
const input = {
  requestId,
  question: "합성 테스트 질문",
  cards: ["과거", "현재", "미래"].map((position, i) => ({
    position,
    name: `Card ${i}`,
    meaning: "합성 의미",
  })),
};
const result = {
  id: "60000000-0000-4000-8000-000000000001",
  createdAt: "2026-10-25T00:00:00Z",
  interpretation: "합성 해석",
};
let pending: boolean;
let completed: boolean;
let failed: boolean;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("LOVABLE_API_KEY", "synthetic-api-key");
  vi.stubEnv("SUPABASE_URL", "https://auth.example.invalid");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable");
  pending = completed = failed = false;
  mocks.rpc.mockImplementation(async (name) => {
    if (name === "claim_tarot_request") {
      if (completed) return { data: { status: "completed", reading: result }, error: null };
      if (failed) return { data: { status: "failed" }, error: null };
      if (pending) return { data: { status: "running" }, error: null };
      pending = true;
      return { data: { status: "claimed" }, error: null };
    }
    if (name === "complete_tarot_request") {
      completed = true;
      return { data: result, error: null };
    }
    if (name === "fail_tarot_request") {
      failed = true;
      return { data: null, error: null };
    }
    throw new Error("Unexpected isolated RPC");
  });
  mocks.insert.mockImplementation(() => {
    const chain = {
      insert: () => chain,
      select: () => chain,
      single: async () => ({ data: { id: result.id, created_at: result.createdAt }, error: null }),
    };
    return chain;
  });
  mocks.claims.mockResolvedValue({ data: { claims: { sub: "synthetic-customer" } }, error: null });
  mocks.client.mockReturnValue({ rpc: mocks.rpc, auth: { getClaims: mocks.claims } });
  fetchMock = vi
    .fn()
    .mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: result.interpretation } }] }),
    );
  vi.stubGlobal("fetch", fetchMock);
});

async function webCall(data = input) {
  const { generateTarotReading } = await import("@/lib/tarot-reading.functions");
  return generateTarotReading({ data });
}
async function toolCall(authenticated: boolean, data = input) {
  const { default: tool } = await import("@/lib/mcp/tools/interpret-tarot-cards");
  return tool.handler(data, {
    isAuthenticated: () => authenticated,
    getToken: () => (authenticated ? "synthetic-token" : undefined),
    getUserId: () => (authenticated ? "synthetic-customer" : undefined),
  } as never);
}

describe("AI reading shared authorization and request guard (mock only)", () => {
  it("reuses a completed request without a second provider request or direct insert", async () => {
    expect(await webCall()).toEqual(result);
    expect(await webCall()).toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("rejects oversized card data before touching the provider", async () => {
    await expect(
      webCall({
        ...input,
        cards: [{ ...input.cards[0], meaning: "x".repeat(501) }, ...input.cards.slice(1)],
      }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects unauthenticated MCP calls before touching the provider", async () => {
    const result = await toolCall(false);
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("uses the same request guard for MCP and web retries", async () => {
    await webCall();
    const response = await toolCall(true);
    expect(response.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.client).toHaveBeenCalledWith(
      "https://auth.example.invalid",
      "synthetic-publishable",
      expect.objectContaining({ global: { headers: { Authorization: "Bearer synthetic-token" } } }),
    );
  });

  it("does not start a second provider call while the first request is running", async () => {
    let release: (response: Response) => void = () => {};
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    );
    const first = webCall();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await expect(webCall()).rejects.toThrow(/처리 중/);
    release(Response.json({ choices: [{ message: { content: result.interpretation } }] }));
    await expect(first).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 402, 500])(
    "marks provider HTTP %s failures terminal without automatic paid retry",
    async (status) => {
      fetchMock.mockResolvedValue(new Response("SYNTHETIC-PRIVATE-PROVIDER-BODY", { status }));
      await expect(webCall()).rejects.toThrow(/자동 재시도/);
      await expect(webCall()).rejects.toThrow(/중복 비용/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mocks.rpc).toHaveBeenCalledWith(
        "fail_tarot_request",
        expect.objectContaining({ p_request_id: requestId }),
      );
    },
  );

  it("handles timeouts using a bounded signal and safe terminal failure", async () => {
    fetchMock.mockRejectedValue(new DOMException("SYNTHETIC-PRIVATE-TIMEOUT", "TimeoutError"));
    await expect(webCall()).rejects.toThrow(/응답 시간/);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    await expect(webCall()).rejects.toThrow(/중복 비용/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries only idempotent persistence when its first response is lost", async () => {
    const original = mocks.rpc.getMockImplementation()!;
    let saves = 0;
    mocks.rpc.mockImplementation(async (name, args) => {
      if (name === "complete_tarot_request" && ++saves === 1)
        return { data: null, error: { message: "SYNTHETIC-PRIVATE-DB-ERROR" } };
      return original(name, args);
    });
    await expect(webCall()).resolves.toEqual(result);
    expect(saves).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not recreate a reading when all persistence attempts fail", async () => {
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name, args) =>
      name === "complete_tarot_request"
        ? { data: null, error: { message: "synthetic" } }
        : original(name, args),
    );
    await expect(webCall()).rejects.toThrow(/저장 결과/);
    await expect(webCall()).rejects.toThrow(/중복 비용/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["rate_limited", "disabled", "request_conflict", "deleted"])(
    "does not contact the provider after guard status %s",
    async (status) => {
      mocks.rpc.mockResolvedValue({ data: { status }, error: null });
      await expect(webCall()).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("requires real configuration and durable storage before any provider request", async () => {
    vi.stubEnv("LOVABLE_API_KEY", "");
    await expect(webCall()).rejects.toThrow(/구성/);
    expect(mocks.rpc).not.toHaveBeenCalled();
    vi.stubEnv("LOVABLE_API_KEY", "synthetic-api-key");
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "synthetic" } });
    await expect(webCall()).rejects.toThrow(/저장소/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects MCP tokens whose verified subject differs from the tool context", async () => {
    mocks.claims.mockResolvedValue({ data: { claims: { sub: "another-user" } }, error: null });
    expect((await toolCall(true)).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("never logs provider bodies, question text, tokens or database errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error("SYNTHETIC-PRIVATE-TOKEN"));
    await expect(webCall()).rejects.toThrow(/불러오지/);
    expect(JSON.stringify(log.mock.calls)).not.toContain("SYNTHETIC-PRIVATE");
    expect(JSON.stringify(log.mock.calls)).not.toContain(input.question);
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-api-key");
    log.mockRestore();
  });

  it.each(["", "x".repeat(20001), 123])(
    "rejects empty, oversized or non-text provider results",
    async (content) => {
      fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content } }] }));
      await expect(webCall()).rejects.toThrow(/올바르지/);
      expect(
        mocks.rpc.mock.calls.filter(([name]) => name === "complete_tarot_request"),
      ).toHaveLength(0);
    },
  );

  it("bounds generated output tokens and validates IDs and duplicate cards", async () => {
    await webCall();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).max_tokens).toBe(2000);
    await expect(webCall({ ...input, requestId: "not-a-uuid" })).rejects.toThrow();
    await expect(
      webCall({ ...input, cards: [input.cards[0], input.cards[0], input.cards[2]] }),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
