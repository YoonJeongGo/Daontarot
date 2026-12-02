import { describe, expect, it, vi } from "vitest";
import {
  listCustomerBlocks,
  parseScheduleInput,
  saveScheduleException,
  setCustomerBlock,
} from "./availability-management";
const id = "40000000-0000-4000-8000-000000000001",
  tarotistId = "20000000-0000-4000-8000-000000000001",
  customerId = "10000000-0000-4000-8000-000000000001";
const input = {
  id,
  tarotistId,
  date: "2099-01-05",
  kind: "closed" as const,
  start: "10:00",
  end: "18:00",
  step: 30,
  reason: "  합성휴무  ",
};
describe("caller-auth schedule and customer management", () => {
  it("validates dates/intervals/reasons and preserves the retry identifier/revision", () => {
    expect(parseScheduleInput(input)).toMatchObject({
      _id: id,
      _start: null,
      _end: null,
      _reason: "합성휴무",
      _expected_revision: null,
    });
    expect(parseScheduleInput({ ...input, kind: "override", expectedRevision: 3 })).toMatchObject({
      _start: "10:00",
      _end: "18:00",
      _expected_revision: 3,
    });
    for (const patch of [
      { date: "2026-02-30" },
      { reason: " " },
      { step: 0 },
      { kind: "blocked" as const, end: "09:00" },
    ])
      expect(() => parseScheduleInput({ ...input, ...patch })).toThrow();
  });
  it("does not report success on DB errors or missing save outcomes", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: "database write failed" } })
      .mockResolvedValueOnce({ data: {}, error: null });
    await expect(saveScheduleException({ rpc }, input)).rejects.toThrow("database write failed");
    await expect(saveScheduleException({ rpc }, input)).rejects.toThrow(/저장 결과/);
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
  });
  it("passes explicit block/unblock intent to one guarded RPC and rejects rating-based reason codes", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { is_active: false, customer_id: customerId, tarotist_id: tarotistId },
      error: null,
    });
    await setCustomerBlock(
      { rpc },
      {
        tarotistId,
        customerId,
        blocked: false,
        reasonCode: "safety",
        internalNote: "검토 후 해제",
        expectedRevision: 2,
      },
    );
    expect(rpc).toHaveBeenCalledWith("set_tarotist_customer_block", {
      _tarotist_id: tarotistId,
      _customer_id: customerId,
      _blocked: false,
      _reason_code: "safety",
      _internal_note: "검토 후 해제",
      _expected_revision: 2,
    });
    await expect(
      setCustomerBlock(
        { rpc },
        { tarotistId, customerId, blocked: true, reasonCode: "low_rating", internalNote: "합성" },
      ),
    ).rejects.toThrow(/차단 사유/);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("refuses incomplete relationship/block reads rather than displaying an empty success state", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "not authorized" } });
    await expect(listCustomerBlocks({ rpc }, tarotistId)).rejects.toThrow("not authorized");
  });
});
