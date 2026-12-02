import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  publicRpc: vi.fn(),
  middlewares: [] as unknown[],
  header: vi.fn(),
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: ((raw: unknown) => unknown) | undefined;
    const builder = {
      middleware: (items: unknown[]) => {
        mocks.middlewares.push(...items);
        return builder;
      },
      inputValidator: (fn: (raw: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler:
        (handler: (options: unknown) => unknown) =>
        (options: { data?: unknown; context?: unknown } = {}) =>
          handler({
            data: validate ? validate(options.data) : options.data,
            context: options.context ?? {
              supabase: { rpc: mocks.rpc },
              userId: "actor-from-claims",
            },
          }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticated: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import {
  createSupportTicketFn,
  listSupportTicketsFn,
  listAdminSupportTicketsFn,
  listSupportDocumentsFn,
  listAdminSupportDocumentsFn,
  getSupportTicketFn,
  sendSupportMessageFn,
  saveSupportDocumentFn,
  publishSupportDocumentFn,
  saveSupportSettingsFn,
  supportRpc,
  listCounselorSupportDocumentsFn,
  getCounselorSupportDocumentFn,
  setSupportDocumentAudienceFn,
} from "./support.functions";
const id = "12345678-1234-4000-8000-123456789abc";
const call = (fn: unknown, data: unknown) =>
  Promise.resolve().then(() => (fn as (options: unknown) => unknown)({ data }));
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.publicRpc.mockReset().mockResolvedValue({ data: { items: [], total: 0 }, error: null });
  mocks.header.mockClear();
});
describe("support application server boundary", () => {
  it("uses authenticated middleware, caller client, trims content and never accepts actor spoofing", async () => {
    expect(mocks.middlewares.length).toBeGreaterThanOrEqual(10);
    await call(createSupportTicketFn, {
      topic: "account",
      subject: " 제목 ",
      body: " 문의 ",
      requestId: id,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("support_create_ticket", {
      _topic: "account",
      _subject: "제목",
      _body: "문의",
      _request_id: id,
    });
    await expect(
      call(createSupportTicketFn, {
        topic: "account",
        subject: "제목",
        body: "문의",
        requestId: id,
        userId: "someone-else",
      }),
    ).rejects.toThrow("입력 내용을 확인");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("owner/admin list flags cannot be changed through user input", async () => {
    await call(listSupportTicketsFn, {});
    await call(listAdminSupportTicketsFn, {});
    expect(mocks.rpc.mock.calls.map((item) => item[1]._admin)).toEqual([false, true]);
    await expect(call(listSupportTicketsFn, { admin: true })).rejects.toThrow();
    await call(listSupportDocumentsFn, { kind: "faq" });
    expect(mocks.publicRpc).toHaveBeenCalledWith("support_list_documents_v2", {
      _kind: "faq",
      _query: "",
      _page: 1,
      _admin: false,
      _audience: "public",
      _purpose: "all",
    });
    await call(listAdminSupportDocumentsFn, { kind: "policy" });
    expect(mocks.rpc).toHaveBeenLastCalledWith("support_list_documents_v2", {
      _kind: "policy",
      _query: "",
      _page: 1,
      _admin: true,
      _audience: "all",
      _purpose: "all",
    });
    await expect(call(listSupportDocumentsFn, { kind: "faq", admin: true })).rejects.toThrow();
    await expect(
      call(listSupportDocumentsFn, { kind: "faq", audience: "counselor" }),
    ).rejects.toThrow();
  });
  it("uses the caller and private responses for internal list/detail and rejects audience spoofing", async () => {
    await call(listCounselorSupportDocumentsFn, {
      kind: "faq",
      purpose: "booking",
      query: " test ",
      page: 2,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith("support_list_documents_v2", {
      _kind: "faq",
      _query: "test",
      _page: 2,
      _admin: false,
      _audience: "counselor",
      _purpose: "booking",
    });
    await call(getCounselorSupportDocumentFn, { documentId: id });
    expect(mocks.rpc).toHaveBeenLastCalledWith("support_get_document_v2", {
      _document_id: id,
      _admin: false,
      _audience: "counselor",
    });
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    await expect(
      call(listCounselorSupportDocumentsFn, { kind: "faq", audience: "all" }),
    ).rejects.toThrow();
    await expect(
      call(getCounselorSupportDocumentFn, { documentId: id, admin: true }),
    ).rejects.toThrow();
  });
  it("requires explicit audience confirmation with both versions and a reason, separately from content save", async () => {
    const input = {
      documentId: id,
      expectedRevision: 2,
      expectedPublicationRevision: 3,
      expectedAudience: "public",
      audience: "counselor",
      confirmed: true,
      reason: " 업무 안내로 변경 ",
      requestId: id,
    };
    await call(setSupportDocumentAudienceFn, input);
    expect(mocks.rpc).toHaveBeenLastCalledWith("support_set_document_audience", {
      _document_id: id,
      _expected_revision: 2,
      _expected_publication_revision: 3,
      _expected_audience: "public",
      _audience: "counselor",
      _confirmed: true,
      _reason: "업무 안내로 변경",
      _request_id: id,
    });
    for (const replacement of [
      { confirmed: false },
      { reason: " " },
      { expectedPublicationRevision: undefined },
      { expectedAudience: undefined },
    ]) {
      await expect(
        call(setSupportDocumentAudienceFn, { ...input, ...replacement }),
      ).rejects.toThrow();
    }
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    await call(saveSupportDocumentFn, {
      documentId: null,
      kind: "faq",
      category: "booking",
      title: "A",
      body: "B",
      version: "1",
      expectedRevision: 0,
      requestId: id,
      purpose: "booking",
      action: "booking",
      sortOrder: 3,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "support_save_document_v2",
      expect.objectContaining({ _purpose: "booking", _action: "booking", _sort_order: 3 }),
    );
  });
  it("bounds all input before RPC calls", async () => {
    for (const body of ["\n\t ", "x".repeat(5001)])
      await expect(
        call(sendSupportMessageFn, { ticketId: id, requestId: id, body }),
      ).rejects.toThrow();
    await expect(call(getSupportTicketFn, { ticketId: "bad", page: 1 })).rejects.toThrow();
    await expect(call(listSupportTicketsFn, { page: 0 })).rejects.toThrow();
    await expect(call(listSupportDocumentsFn, { kind: "unknown" })).rejects.toThrow();
    await expect(
      call(saveSupportDocumentFn, {
        documentId: null,
        kind: "policy",
        category: "borrowed-rule",
        title: "A",
        body: "B",
        version: "1",
        expectedRevision: 0,
        requestId: id,
      }),
    ).rejects.toThrow();
    await expect(
      call(saveSupportSettingsFn, {
        hours: "x".repeat(2001),
        timezone: "Asia/Seoul",
        introduction: null,
        expectedRevision: 0,
        requestId: id,
      }),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("publication forwards both content and publication revisions with explicit policy confirmation", async () => {
    const data = {
      documentId: id,
      expectedRevision: 4,
      expectedPublicationRevision: 2,
      publish: true,
      policyConfirmed: true,
      requestId: id,
    };
    await call(publishSupportDocumentFn, data);
    expect(mocks.rpc).toHaveBeenCalledWith("support_publish_document", {
      _document_id: id,
      _expected_revision: 4,
      _expected_publication_revision: 2,
      _publish: true,
      _policy_confirmed: true,
      _request_id: id,
    });
    const { expectedPublicationRevision: _, ...missing } = data;
    await expect(call(publishSupportDocumentFn, missing)).rejects.toThrow();
  });
  it("maps known errors and does not expose raw database/connection data", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "SUPPORT_CONFLICT" } });
    await expect(call(listSupportTicketsFn, {})).rejects.toThrow("최신 내용을 다시 불러와");
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "private.support_messages secret-token connection://private" },
    });
    await expect(call(listSupportTicketsFn, {})).rejects.toThrow("요청을 처리하지 못했습니다");
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    await expect(
      supportRpc({ rpc: async () => ({ data: null, error: null }) }, "empty"),
    ).rejects.toThrow("요청을 처리하지 못했습니다");
  });
});
