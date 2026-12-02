import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  callCatalogManagement,
  catalogManagementNotices as notices,
  catalogManagementRpcNotice,
  classifyCatalogManagementFailure,
  parseCatalogManagementInput,
  safeCatalogManagementError,
} from "./catalog-management-feedback";

describe("catalog management failure boundary", () => {
  it.each([
    ["Authentication required", "authentication"],
    ["Counselor management access required", "forbidden"],
    ["Profile changed; reload before saving", "conflict"],
    ["Extensions changed; reload", "conflict"],
    ["FAQ changed; reload", "conflict"],
    ["Invalid profile text or URL", "invalid"],
    ["Invalid FAQ", "invalid"],
    ["Publication revision required", "invalid"],
  ] as const)("recognizes exact raised %s without exposing details", (message, kind) => {
    const error = { code: "P0001", message, details: "private row", hint: "private input" };
    expect(catalogManagementRpcNotice(error)).toBe(notices[kind]);
    expect(classifyCatalogManagementFailure(new Error(catalogManagementRpcNotice(error)))).toBe(
      kind,
    );
  });
  it.each([
    { message: "Counselor management access required" },
    { code: "42501", message: "Counselor management access required" },
    { code: "P0001", message: "Counselor management access required private input" },
    { code: "P0001", message: "Profile changed; reload before saving\nprivate row" },
    { code: "P0001", message: "Invalid unrelated record" },
    { code: "P0001", message: "toString" },
    { code: "P0001", message: { private: true } },
    new Error("비공개 입력 내용"),
  ])("does not turn an unrecognized error into a confirmed refusal", (error) => {
    expect(catalogManagementRpcNotice(error)).toBe(notices.unknown);
    expect(safeCatalogManagementError(error)).toBe(notices.unknown);
  });
  it("allows only fixed local client notices", () => {
    expect(safeCatalogManagementError(new Error(notices.conflict))).toBe(notices.conflict);
    expect(classifyCatalogManagementFailure(notices.forbidden)).toBe("forbidden");
    expect(classifyCatalogManagementFailure({ message: notices.forbidden })).toBe("unknown");
    expect(safeCatalogManagementError(new Error(notices.invalid + " private text"))).toBe(
      notices.unknown,
    );
  });
  it("sanitizes local input validation without weakening it", () => {
    const schema = z.object({ revision: z.number().int().nonnegative() }).strict();
    expect(parseCatalogManagementInput(schema, { revision: 0 })).toEqual({ revision: 0 });
    expect(() => parseCatalogManagementInput(schema, { revision: -1 })).toThrow(notices.invalid);
    expect(() =>
      parseCatalogManagementInput(schema, { revision: 0, requestId: "unsupported" }),
    ).toThrow(notices.invalid);
  });
  it("classifies rejected transport as unknown even if it contains a familiar SQL message", async () => {
    const rpc = vi
      .fn()
      .mockRejectedValue({ code: "P0001", message: "Counselor management access required" });
    await expect(
      callCatalogManagement({ rpc }, "save_catalog_profile", {}, (value) => value),
    ).rejects.toThrow(notices.unknown);
  });
  it("returns validated success, but never treats an unusable reply as a failed write", async () => {
    const schema = z.object({ revision: z.number().int() }).strict();
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { revision: 2 }, error: null })
      .mockResolvedValueOnce({ data: { private: "wrong shape" }, error: null })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        data: null,
        error: { code: "P0001", message: "FAQ changed; reload" },
      });
    const invoke = () =>
      callCatalogManagement({ rpc }, "save_catalog_profile", {}, (value) => schema.parse(value));
    expect(await invoke()).toEqual({ revision: 2 });
    await expect(invoke()).rejects.toThrow(notices.unknown);
    await expect(invoke()).rejects.toThrow(notices.unknown);
    await expect(invoke()).rejects.toThrow(notices.conflict);
    expect(rpc).toHaveBeenCalledTimes(4);
  });
});
