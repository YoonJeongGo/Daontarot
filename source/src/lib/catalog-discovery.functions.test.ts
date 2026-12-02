import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PopularTopics } from "./catalog-discovery";
import { catalogManagementNotices as notices } from "./catalog-management-feedback";
const mocks = vi.hoisted(() => ({ publicRpc: vi.fn(), callerRpc: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (value: unknown) => unknown = (value) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: (value: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (options?: { data?: unknown }) =>
        fn({
          data: validate(options?.data),
          context: {
            userId: "10000000-0000-4000-8000-000000000001",
            supabase: { rpc: mocks.callerRpc },
          },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import {
  getCatalogExtensionManagementFn,
  getPopularCatalogTopicsFn,
  publishCatalogFaqsFn,
  saveCatalogExtensionsFn,
} from "./catalog-discovery.functions";
const invoke = () => (getPopularCatalogTopicsFn as unknown as () => Promise<PopularTopics>)();
const legacy = { days: 7, minimumMembers: 5, items: [{ topic: "마음" }] };
const current = {
  ...legacy,
  computedAt: "2026-11-02T06:00:00+00:00",
  windowStart: "2026-10-27",
  windowEnd: "2026-11-02",
  timeZone: "Asia/Seoul",
};
beforeEach(() => {
  vi.resetAllMocks();
});

const management = {
  actorId: "10000000-0000-4000-8000-000000000001",
  counselorId: "20000000-0000-4000-8000-000000000001",
  revision: 4,
  publicationRevision: 2,
  published: true,
  area: "seoul",
  faqs: [{ question: "질문", answer: "답변" }],
};
const faqRead = () =>
  getCatalogExtensionManagementFn({ data: { counselorId: management.counselorId } });
describe("FAQ management authenticated response and mutation boundary", () => {
  it("uses only the caller RPC and verifies the complete management result", async () => {
    mocks.callerRpc.mockResolvedValue({ data: management, error: null });
    expect(await faqRead()).toEqual(management);
    expect(mocks.callerRpc).toHaveBeenCalledExactlyOnceWith("get_catalog_extension_management", {
      _counselor_id: management.counselorId,
    });
    expect(mocks.publicRpc).not.toHaveBeenCalled();
  });
  it.each([
    { ...management, actorId: "10000000-0000-4000-8000-000000000002" },
    { ...management, counselorId: "20000000-0000-4000-8000-000000000002" },
    { ...management, revision: -1 },
    { ...management, publicationRevision: "3" },
    { ...management, published: null },
    { ...management, privateContents: "do not expose" },
  ])(
    "treats a malformed or wrong-scope response as unknown, never as confirmed write failure",
    async (data) => {
      mocks.callerRpc.mockResolvedValue({ data, error: null });
      await expect(faqRead()).rejects.toThrow(notices.unknown);
    },
  );
  it("classifies only an exact SQL permission refusal and retains no raw private diagnostic", async () => {
    mocks.callerRpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "Counselor management access required",
        details: "private value",
      },
    });
    await expect(faqRead()).rejects.toThrow(notices.forbidden);
    mocks.callerRpc.mockRejectedValue(new Error("Counselor management access required"));
    await expect(faqRead()).rejects.toThrow(notices.unknown);
  });
  it("keeps save normalization and revision CAS without inventing request idempotency", async () => {
    const input = {
      counselorId: management.counselorId,
      revision: 4,
      area: "seoul",
      faqs: [{ question: " 질문 ", answer: " 답변 " }],
    };
    mocks.callerRpc.mockResolvedValue({ data: { ...management, revision: 5 }, error: null });
    expect((await saveCatalogExtensionsFn({ data: input })).revision).toBe(5);
    expect(mocks.callerRpc).toHaveBeenCalledExactlyOnceWith("save_catalog_extensions", {
      _settings: { ...input, faqs: management.faqs },
    });
    expect(mocks.callerRpc.mock.calls[0][1]._settings).not.toHaveProperty("requestId");
    mocks.callerRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "Extensions changed; reload" },
    });
    await expect(saveCatalogExtensionsFn({ data: input })).rejects.toThrow(notices.conflict);
  });
  it("retains both publication CAS revisions and a separate publish action", async () => {
    const input = {
      counselorId: management.counselorId,
      revision: 4,
      publicationRevision: 2,
      publish: false,
    };
    mocks.callerRpc.mockResolvedValue({
      data: { ...management, publicationRevision: 3, published: false },
      error: null,
    });
    expect((await publishCatalogFaqsFn({ data: input })).published).toBe(false);
    expect(mocks.callerRpc).toHaveBeenCalledExactlyOnceWith("publish_catalog_faqs", {
      _counselor_id: management.counselorId,
      _revision: 4,
      _publication_revision: 2,
      _publish: false,
    });
    mocks.callerRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "FAQ changed; reload" },
    });
    await expect(publishCatalogFaqsFn({ data: input })).rejects.toThrow(notices.conflict);
  });
  it("rejects invalid local input without contacting the RPC or leaking the supplied text", () => {
    expect(() =>
      saveCatalogExtensionsFn({
        data: {
          counselorId: management.counselorId,
          revision: 4,
          area: "seoul",
          faqs: [{ question: "", answer: "private text" }],
        },
      }),
    ).toThrow(notices.invalid);
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });
});
describe("public popularity projection boundary", () => {
  it.each([legacy, current])(
    "reads only the existing public projection and preserves compatible metadata",
    async (data) => {
      mocks.publicRpc.mockResolvedValue({ data, error: null });
      expect(await invoke()).toEqual(data);
      expect(mocks.publicRpc).toHaveBeenCalledExactlyOnceWith("get_catalog_popular_topics", {});
      expect(mocks.callerRpc).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...current, items: [{ topic: "내 비공개 문구" }] },
    { ...current, items: [{ topic: "마음", userIds: ["private"] }] },
    { ...current, computedAt: "not-a-date" },
    { ...legacy, computedAt: current.computedAt },
  ])("rejects private terms or malformed metadata before reaching the public UI", async (data) => {
    mocks.publicRpc.mockResolvedValue({ data, error: null });
    await expect(invoke()).rejects.toThrow();
  });
  it("keeps RPC failure distinct from an empty successful result", async () => {
    mocks.publicRpc.mockResolvedValueOnce({ data: null, error: { message: "private diagnostic" } });
    await expect(invoke()).rejects.toThrow("정보를 저장하거나 불러오지 못했습니다");
    mocks.publicRpc.mockResolvedValueOnce({ data: { ...current, items: [] }, error: null });
    expect((await invoke()).items).toEqual([]);
  });
});
