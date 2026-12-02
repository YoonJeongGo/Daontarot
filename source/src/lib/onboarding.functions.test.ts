import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyOnboardingDraft } from "./onboarding.types";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
const applicantA = "20000000-0000-4000-8000-000000000001";
const applicantB = "20000000-0000-4000-8000-000000000002";
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (opts: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: applicantA, supabase: { rpc: mocks.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: vi.fn() }));
import {
  getOnboardingFn,
  getMyOnboardingConsentFn,
  chooseOnboardingConsentFn,
  saveOnboardingFn,
  submitOnboardingFn,
  withdrawOnboardingFn,
  reviewOnboardingFn,
  approveOnboardingFn,
} from "./onboarding.functions";

const requestId = "10000000-0000-4000-8000-000000000001";
const save = (fields: Record<string, unknown>) =>
  Promise.resolve().then(() =>
    saveOnboardingFn({
      data: { draft: { ...emptyOnboardingDraft, ...fields }, expectedRevision: 1, requestId },
    }),
  );
beforeEach(() => mocks.rpc.mockReset());

describe("applicant session binding", () => {
  it("validates signed-in consent reads and revision-bound writes against the expected actor", async () => {
    const read = { applicationId: requestId, expectedActorId: applicantB };
    const choice = {
      ...read,
      purpose: "onboarding_message" as const,
      documentId: requestId,
      revision: 2,
      decision: "agreed" as const,
      previousId: null,
      requestId,
    };
    await expect(async () => getMyOnboardingConsentFn({ data: read })).rejects.toThrow(
      "다시 로그인해 주세요.",
    );
    await expect(async () => chooseOnboardingConsentFn({ data: choice })).rejects.toThrow(
      "다시 로그인해 주세요.",
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: { eventId: requestId }, error: null });
    expect(
      await chooseOnboardingConsentFn({ data: { ...choice, expectedActorId: applicantA } }),
    ).toEqual({ eventId: requestId });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("onboarding_choose_consent", {
      _application_id: requestId,
      _expected_actor_id: applicantA,
      _purpose: "onboarding_message",
      _document_id: requestId,
      _document_revision: 2,
      _decision: "agreed",
      _previous_id: null,
      _request_id: requestId,
    });
  });
  it("reads the current applicant without passing a client supplied owner to the RPC", async () => {
    const detail = { application: null, events: [], existingCounselors: [] };
    mocks.rpc.mockResolvedValue({ data: detail, error: null });
    expect(await getOnboardingFn({ data: { expectedActorId: applicantA } })).toEqual(detail);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("onboarding_get_application", {
      _application_id: null,
    });
  });
  it("rejects reads and applicant writes before RPC when the form belongs to the previous session", async () => {
    const input = {
      applicationId: requestId,
      expectedRevision: 1,
      expectedActorId: applicantB,
      requestId,
    };
    for (const invoke of [
      () => getOnboardingFn({ data: { expectedActorId: applicantB } }),
      () =>
        saveOnboardingFn({
          data: {
            draft: emptyOnboardingDraft,
            expectedRevision: 0,
            expectedActorId: applicantB,
            requestId,
          },
        }),
      () => submitOnboardingFn({ data: { ...input, confirmed: true } }),
      () => withdrawOnboardingFn({ data: input }),
      () =>
        reviewOnboardingFn({ data: { ...input, note: "심사 보완", status: "needs_information" } }),
      () =>
        approveOnboardingFn({
          data: { ...input, note: "승인 안내", confirmedProfile: true, price30min: 30000 },
        }),
    ])
      await expect(async () => {
        await invoke();
      }).rejects.toThrow("다시 로그인해 주세요.");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("office answer in the applicant save receipt", () => {
  it.each([true, false, null])(
    "forwards the exact answer (%s) and uses the stored response",
    async (hasConsultationOffice) => {
      const receipt = { id: "owned-application", revision: 2, hasConsultationOffice };
      mocks.rpc.mockResolvedValue({ data: receipt, error: null });
      expect(await save({ hasConsultationOffice })).toEqual(receipt);
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("onboarding_save_draft", {
        _draft: { ...emptyOnboardingDraft, hasConsultationOffice },
        _expected_revision: 1,
        _request_id: requestId,
      });
    },
  );
  it("accepts an older receipt without inventing an answer; an older request can also return the already stored answer", async () => {
    for (const receipt of [{ revision: 2 }, { revision: 2, hasConsultationOffice: false }]) {
      mocks.rpc.mockResolvedValue({ data: receipt, error: null });
      expect(await save({})).toEqual(receipt);
      expect(mocks.rpc.mock.calls.at(-1)?.[1]._draft).not.toHaveProperty("hasConsultationOffice");
    }
  });
  it("rejects an invalid type before RPC and cannot acknowledge a mismatched stored answer or revision", async () => {
    await expect(save({ hasConsultationOffice: "false" })).rejects.toThrow("입력 형식");
    expect(mocks.rpc).not.toHaveBeenCalled();
    for (const receipt of [
      { revision: 2 },
      { revision: 2, hasConsultationOffice: true },
      { revision: 3, hasConsultationOffice: false },
    ]) {
      mocks.rpc.mockResolvedValue({ data: receipt, error: null });
      await expect(save({ hasConsultationOffice: false })).rejects.toThrow(
        "저장 결과를 확인하지 못했어요",
      );
    }
  });
});
