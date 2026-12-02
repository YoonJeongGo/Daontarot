import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  middleware: vi.fn(),
  header: vi.fn(),
  actor: "11111111-1111-4111-8111-111111111111",
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (input: unknown) => unknown = (input) => input;
    const builder = {
      middleware: mocks.middleware.mockImplementation(() => builder),
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { supabase: { rpc: mocks.rpc }, userId: mocks.actor },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { callerRequired: true },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.rpc }) }));
import {
  getCatalogManagementFn,
  getCounselorProfileFn,
  saveCounselorProfileFn,
} from "./catalog.functions";
import { catalogManagementNotices as notices } from "./catalog-management-feedback";
const id = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const profile = {
  counselorId: id,
  revision: 1,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: ["진로"],
  styleTags: [],
  introduction: "소개",
  photoUrl: "",
  cases: [{ title: "사례", body: "내용" }],
  blogLinks: [],
};
const result = () => ({
  actorId: mocks.actor,
  isAdmin: true,
  counselors: [{ id, name: "시험 상담사" }],
  selected: {
    id,
    name: "시험 상담사",
    title: "상담",
    specialty: "타로",
    photoUrl: null,
    price30min: 100,
    region: "서울",
    fields: ["tarot"],
    methods: ["booking"],
    concernTags: ["진로"],
    styleTags: [],
    presence: "offline",
    todayAvailable: false,
    reviewCount: 0,
    averageRating: null,
    createdAt: "2026-11-02T00:00:00Z",
    introduction: "소개",
    updatedAt: "2026-11-02T00:00:00Z",
    revision: 2,
    cases: [{ title: "사례", body: "내용" }],
    blogLinks: [],
    coupon: null,
    vacation: {
      state: "none",
      startsAt: null,
      endsAt: null,
      asOf: "2026-11-06T00:00:00Z",
      nextBoundary: null,
    },
  },
});
type ServerFn = (options: { data: unknown }) => Promise<unknown>;
const get = async (data: unknown = { counselorId: id }) =>
  (getCatalogManagementFn as unknown as ServerFn)({ data });
const save = async (data: unknown = profile) =>
  (saveCounselorProfileFn as unknown as ServerFn)({ data });
beforeEach(() => {
  mocks.rpc.mockReset();
});
describe("caller-authenticated catalog management response boundary", () => {
  it("retains managed link identity and minimal state without accepting malformed or internal fields", async () => {
    const link = {
      id: other,
      revision: 2,
      label: "소개",
      url: "https://example.invalid/a",
      hidden: true,
      moderationRevision: 1,
    };
    const data = { ...result(), selected: { ...result().selected, blogLinks: [link] } };
    mocks.rpc.mockResolvedValue({ data, error: null });
    expect(await get()).toEqual(data);
    for (const bad of [
      { ...link, id: undefined },
      { ...link, revision: -1 },
      { ...link, hidden: "true" },
      { ...link, moderationReason: "internal" },
    ]) {
      mocks.rpc.mockResolvedValue({
        data: { ...data, selected: { ...data.selected, blogLinks: [bad] } },
        error: null,
      });
      await expect(get()).rejects.toThrow(notices.unknown);
    }
    mocks.rpc.mockResolvedValue({
      data: { ...data, selected: { ...data.selected, blogLinks: [link, link] } },
      error: null,
    });
    await expect(get()).rejects.toThrow(notices.unknown);
  });
  it("uses only the existing read RPC with the selected identity", async () => {
    mocks.rpc.mockResolvedValue({ data: result(), error: null });
    expect(await get()).toEqual(result());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_catalog_management", {
      _counselor_id: id,
    });
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mocks.header).toHaveBeenCalledWith("Vary", "Authorization");
  });
  it("serves only strict public link identity/content and explicitly avoids cached hidden URLs", async () => {
    const link = { id: other, revision: 2, label: "공개 링크", url: "https://example.invalid/a" };
    const data = { ...result().selected, blogLinks: [link] };
    mocks.rpc.mockResolvedValue({ data, error: null });
    expect(
      await (getCounselorProfileFn as unknown as ServerFn)({ data: { counselorId: id } }),
    ).toEqual(data);
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "no-store");
    for (const blogLinks of [
      [{ ...link, hidden: true }],
      [{ ...link, reason: "internal" }],
      [{ ...link, id: undefined }],
      [link, link],
      [{ ...link, url: "javascript:alert(1)" }],
    ]) {
      mocks.rpc.mockResolvedValue({ data: { ...data, blogLinks }, error: null });
      await expect(
        (getCounselorProfileFn as unknown as ServerFn)({ data: { counselorId: id } }),
      ).rejects.toThrow("공개된 선생님 소개를 확인하지 못했습니다.");
    }
  });
  it("sends the validated profile only, without invented request id or retry", async () => {
    mocks.rpc.mockResolvedValue({ data: result(), error: null });
    expect(await save({ ...profile, introduction: "  소개  " })).toEqual(result());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("save_catalog_profile", {
      _profile: profile,
    });
  });
  it.each([
    ["Counselor management access required", notices.forbidden],
    ["Profile changed; reload before saving", notices.conflict],
    ["Invalid case", notices.invalid],
  ])("provides a fixed notice for confirmed %s", async (message, notice) => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message, details: "private row" },
    });
    await expect(save()).rejects.toThrow(notice);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("does not guess whether a lost response committed", async () => {
    mocks.rpc.mockRejectedValue(new Error("network with private data"));
    await expect(save()).rejects.toThrow(notices.unknown);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([0, 1, 3])(
    "does not accept an unexpected saved revision %s as success",
    async (revision) => {
      mocks.rpc.mockResolvedValue({
        data: { ...result(), selected: { ...result().selected, revision } },
        error: null,
      });
      await expect(save()).rejects.toThrow(notices.unknown);
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    () => ({}),
    () => ({ ...result(), actorId: other }),
    () => ({ ...result(), selected: null }),
    () => ({ ...result(), selected: { ...result().selected, id: other } }),
    () => ({ ...result(), selected: { ...result().selected, revision: "2" } }),
    () => ({ ...result(), counselors: [] }),
    () => ({
      ...result(),
      counselors: [
        { id, name: "A" },
        { id, name: "B" },
      ],
    }),
  ])("rejects malformed or mismatched success as unconfirmed", async (reply) => {
    mocks.rpc.mockResolvedValue({ data: reply(), error: null });
    await expect(get()).rejects.toThrow(notices.unknown);
    await expect(save()).rejects.toThrow(notices.unknown);
  });
  it("retains the valid no-selection read but never accepts it for a requested target", async () => {
    const empty = { actorId: mocks.actor, isAdmin: true, counselors: [], selected: null };
    mocks.rpc.mockResolvedValue({ data: empty, error: null });
    expect(await get({})).toEqual(empty);
    await expect(get()).rejects.toThrow(notices.unknown);
  });
  it("rejects invalid inputs before RPC with no diagnostic payload", async () => {
    await expect(save({ ...profile, requestId: other })).rejects.toThrow(notices.invalid);
    await expect(save({ ...profile, fields: ["unoffered"] })).rejects.toThrow(notices.invalid);
    await expect(get({ counselorId: "invalid" })).rejects.toThrow(notices.invalid);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
