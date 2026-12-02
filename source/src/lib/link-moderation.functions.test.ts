import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  linkIds as id,
  linkReportFixture,
  hiddenLinkFixture,
} from "@/test/link-moderation-fixtures";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  methods: [] as string[],
  middleware: [] as unknown[],
  header: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: ({ method }: { method: string }) => {
    mocks.methods.push(method);
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: (value: unknown) => {
        mocks.middleware.push(value);
        return builder;
      },
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (args: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: "11111111-1111-4111-8111-111111111111", supabase: { rpc: mocks.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { caller: true },
}));
import * as api from "./link-moderation.functions";
import {
  classifyLinkModerationFailure,
  linkModerationNotices as notices,
  linkModerationRpcNotice,
  parseLinkModerationSearch,
  safeLinkModerationError,
} from "./link-moderation";
type Fn = (args: { data: unknown }) => Promise<unknown>;
const invoke = (fn: unknown, data: unknown) => (fn as Fn)({ data });
const report = {
  linkId: id.link,
  linkRevision: 2,
  reason: "privacy",
  detail: " 합성 신고 내용입니다 ",
  requestId: id.request,
};
const moderate = {
  reportId: id.report,
  reportRevision: 0,
  linkRevision: 3,
  moderationRevision: 0,
  action: "hide",
  reason: "합성 처리 사유입니다",
  confirmed: true,
  requestId: id.request,
};
const reportAck = () => ({
  actorId: id.actor,
  reportId: id.report,
  linkId: id.link,
  linkRevision: 2,
  status: "open",
  reportRevision: 0,
  duplicate: false,
});
const moderateAck = () => ({
  actorId: id.actor,
  reportId: id.report,
  linkId: id.link,
  linkRevision: 3,
  reportRevision: 1,
  moderationRevision: 1,
  action: "hide",
});
const answer = (data: unknown) => mocks.rpc.mockResolvedValue({ data, error: null });
beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.header.mockClear();
});
describe("link report caller boundary", () => {
  it("requires caller auth on all seven RPCs and uses private no-store responses", async () => {
    expect(mocks.methods).toEqual(["POST", "GET", "GET", "GET", "POST", "GET", "POST"]);
    expect(mocks.middleware).toHaveLength(7);
    for (const value of mocks.middleware) expect(value).toEqual([{ caller: true }]);
    answer(reportAck());
    await invoke(api.linkReportFn, report);
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mocks.header).toHaveBeenCalledWith("Vary", "Authorization");
  });
  it("sends only stable link identity and text, not caller snapshots, and reuses exact request ID", async () => {
    answer(reportAck());
    await invoke(api.linkReportFn, report);
    await invoke(api.linkReportFn, report);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "catalog_link_report", {
      _link_id: id.link,
      _expected_revision: 2,
      _reason: "privacy",
      _detail: "합성 신고 내용입니다",
      _request_id: id.request,
    });
    expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  });
  it.each([
    { ...report, url: "https://example.invalid" },
    { ...report, counselorId: id.counselor },
    { ...report, detail: "짧음" },
    { ...report, reason: "invented" },
    { ...report, linkRevision: -1 },
    { ...report, requestId: "invalid" },
  ])("rejects unsupported or invalid report input before RPC", async (input) => {
    await expect(async () => invoke(api.linkReportFn, input)).rejects.toThrow(notices.invalid);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    "LINK_AUTH_REQUIRED",
    "LINK_FORBIDDEN",
    "LINK_UNAVAILABLE",
    "LINK_CONFLICT",
    "LINK_REQUEST_CONFLICT",
    "LINK_INVALID",
    "LINK_RATE_LIMIT",
  ])("sanitizes exact raised error %s", async (message) => {
    const error = { code: "P0001", message, details: "private row" };
    mocks.rpc.mockResolvedValue({ data: null, error });
    const expected = linkModerationRpcNotice(error);
    expect(expected).not.toBe(notices.unknown);
    await expect(invoke(api.linkReportFn, report)).rejects.toThrow(expected);
    expect(expected).not.toContain("private");
  });
  it.each([
    { code: "42501", message: "LINK_FORBIDDEN" },
    { code: "P0001", message: "LINK_INVALID private" },
    { code: "P0001", message: "toString" },
  ])("never classifies arbitrary provider text as known failure", async (error) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    await expect(invoke(api.linkReportFn, report)).rejects.toThrow(notices.unknown);
  });
  it("keeps a lost response uncertain even if the rejected transport resembles a refusal", async () => {
    mocks.rpc.mockRejectedValue({ code: "P0001", message: "LINK_FORBIDDEN" });
    await expect(invoke(api.linkReportFn, report)).rejects.toThrow(notices.unknown);
  });
  it.each([
    { actorId: id.other },
    { linkId: id.other },
    { linkRevision: 9 },
    { unexpected: "private" },
  ])("does not confirm a mismatched/malformed write ack", async (patch) => {
    answer({ ...reportAck(), ...patch });
    await expect(invoke(api.linkReportFn, report)).rejects.toThrow(notices.unknown);
  });
  it("preserves duplicate ACK without inventing a fresh report", async () => {
    answer({ ...reportAck(), duplicate: true, status: "resolved" });
    await expect(invoke(api.linkReportFn, report)).resolves.toMatchObject({
      duplicate: true,
      status: "resolved",
    });
  });
  it("pins own list to requested counselor and link while excluding admin-only fields", async () => {
    const {
      counselorName: _name,
      current: _current,
      audit: _audit,
      auditTotal: _count,
      ...own
    } = linkReportFixture();
    answer({ actorId: id.actor, items: [own], page: 2, size: 10, total: 11 });
    await expect(
      invoke(api.linkMyReportsFn, { counselorId: id.counselor, linkId: id.link, page: 2 }),
    ).resolves.toMatchObject({ page: 2 });
    answer({
      actorId: id.actor,
      items: [{ ...own, counselorId: id.other }],
      page: 2,
      size: 10,
      total: 11,
    });
    await expect(
      invoke(api.linkMyReportsFn, { counselorId: id.counselor, page: 2 }),
    ).rejects.toThrow(notices.unknown);
  });
  it("validates actual list filters and independent audit page", async () => {
    answer({
      actorId: id.actor,
      canModerate: false,
      items: [linkReportFixture()],
      counselors: [],
      total: 1,
      page: 1,
      size: 10,
    });
    await expect(
      invoke(api.linkReportsFn, { status: "open", query: "  상담사 " }),
    ).resolves.toMatchObject({ canModerate: false });
    expect(mocks.rpc).toHaveBeenLastCalledWith("catalog_link_reports", {
      _status: "open",
      _query: "상담사",
      _counselor_id: null,
      _page: 1,
    });
    await expect(invoke(api.linkReportsFn, { status: "resolved" })).rejects.toThrow(
      notices.unknown,
    );
    answer({
      actorId: id.actor,
      canModerate: true,
      item: linkReportFixture(),
      auditPage: 2,
      auditSize: 20,
    });
    await expect(
      invoke(api.linkReportGetFn, { reportId: id.report, auditPage: 2 }),
    ).resolves.toMatchObject({ auditPage: 2 });
    await expect(invoke(api.linkReportGetFn, { reportId: id.other, auditPage: 2 })).rejects.toThrow(
      notices.unknown,
    );
  });
  it("uses all three expected revisions and explicit confirmation for current target", async () => {
    answer(moderateAck());
    await invoke(api.linkModerateFn, moderate);
    expect(mocks.rpc).toHaveBeenLastCalledWith("catalog_link_moderate", {
      _report_id: id.report,
      _expected_report_revision: 0,
      _expected_link_revision: 3,
      _expected_moderation_revision: 0,
      _action: "hide",
      _reason: moderate.reason,
      _confirmed: true,
      _request_id: id.request,
    });
    await expect(async () =>
      invoke(api.linkModerateFn, { ...moderate, confirmed: false }),
    ).rejects.toThrow(notices.invalid);
  });
  it.each([{ reportRevision: 0 }, { linkRevision: 4 }, { action: "keep" }, { actorId: id.other }])(
    "keeps mismatched moderation ACK uncertain",
    async (patch) => {
      answer({ ...moderateAck(), ...patch });
      await expect(invoke(api.linkModerateFn, moderate)).rejects.toThrow(notices.unknown);
    },
  );
  it("lists only effective hidden undeleted links and restores with stable identity/CAS", async () => {
    answer({
      actorId: id.actor,
      canModerate: true,
      items: [hiddenLinkFixture()],
      counselors: [],
      total: 1,
      page: 1,
      size: 10,
    });
    await expect(invoke(api.hiddenLinksFn, {})).resolves.toMatchObject({ total: 1 });
    answer({
      actorId: id.actor,
      linkId: id.link,
      linkRevision: 3,
      moderationRevision: 2,
      action: "restore",
    });
    await invoke(api.linkRestoreFn, {
      linkId: id.link,
      linkRevision: 3,
      moderationRevision: 1,
      reason: "현재 링크 확인 완료",
      confirmed: true,
      requestId: id.request,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith("catalog_link_restore", {
      _link_id: id.link,
      _expected_revision: 3,
      _expected_moderation_revision: 1,
      _reason: "현재 링크 확인 완료",
      _confirmed: true,
      _request_id: id.request,
    });
  });
  it("sanitizes navigation and messages without accepting external actor identifiers", () => {
    expect(
      parseLinkModerationSearch({
        page: "2",
        query: " q ",
        status: "all",
        view: "hidden",
        reportId: id.report,
      }),
    ).toMatchObject({ page: 2, query: "q", status: "all", view: "hidden", reportId: id.report });
    expect(
      parseLinkModerationSearch({
        page: [2],
        reportId: "broken",
        counselorId: [id.counselor],
        view: "x",
      }),
    ).toMatchObject({ page: 1, reportId: null, counselorId: null, view: "reports" });
    expect(classifyLinkModerationFailure(new Error(notices.forbidden))).toBe("forbidden");
    expect(safeLinkModerationError({ message: notices.forbidden })).toBe(notices.unknown);
  });
});
