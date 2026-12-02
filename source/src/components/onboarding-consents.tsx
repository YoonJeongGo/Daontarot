import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { SupportFeedback, SupportLoadState, supportPanel } from "./support-ui";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { supportDate } from "@/lib/support-format";
import {
  chooseOnboardingConsentFn,
  getMyOnboardingConsentFn,
  getPublishedOnboardingTermsFn,
} from "@/lib/onboarding.functions";
import type {
  OnboardingConsentDecision,
  OnboardingConsentRow,
  OnboardingPolicyVersion,
} from "@/lib/onboarding.types";

type Applicant = { applicationId: string; expectedActorId: string };
const labels = { onboarding_message: "메시지 수신", onboarding_recording: "통화 녹취" };
const decisions = { agreed: "동의", declined: "동의하지 않음", withdrawn: "동의 철회" };

export function OnboardingConsents({ applicant }: { applicant?: Applicant }) {
  const getTerms = useServerFn(getPublishedOnboardingTermsFn);
  const getMine = useServerFn(getMyOnboardingConsentFn);
  const key = applicant ? applicant.expectedActorId + ":" + applicant.applicationId : "public";
  const state = useCommunityLoad("onboarding:consent:" + key, true, () =>
    applicant ? getMine({ data: applicant }) : getTerms(),
  );
  if (state.data && !state.data.items.length) return null;
  return (
    <section className={supportPanel} aria-label="입점 선택 동의">
      <h2 className="text-lg font-semibold">입점 선택 동의</h2>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <p>
            각 약관을 확인하고 선택할 수 있습니다. 선택하지 않아도 입점 신청을 제출할 수 있습니다.
          </p>
          {state.data.items.map((row) => (
            <ConsentItem
              key={key + ":" + row.purpose}
              row={row}
              applicant={applicant}
              reload={state.reload}
            />
          ))}
        </>
      )}
    </section>
  );
}

function ConsentItem({
  row,
  applicant,
  reload,
}: {
  row: OnboardingConsentRow;
  applicant?: Applicant;
  reload: () => void;
}) {
  const choose = useServerFn(chooseOnboardingConsentFn);
  const mutation = useSupportMutation(applicant?.expectedActorId ?? "public");
  const { last, policy, purpose } = row;
  const currentDecision =
    last && policy && last.documentId === policy.documentId && last.revision === policy.revision
      ? last.decision
      : null;
  const save = (decision: OnboardingConsentDecision, document: OnboardingPolicyVersion) => {
    if (!applicant) return;
    const data = {
      ...applicant,
      purpose,
      documentId: document.documentId,
      revision: document.revision,
      decision,
      previousId: last?.id ?? null,
    };
    void mutation.run(
      "onboarding-consent-" + purpose,
      data,
      (requestId) => choose({ data: { ...data, requestId } }),
      reload,
    );
  };
  return (
    <article className="mt-4 space-y-2 rounded-md border p-3" aria-label={labels[purpose]}>
      <h3 className="font-semibold">{labels[purpose]}</h3>
      {policy && (
        <details>
          <summary className="cursor-pointer">
            {policy.title} · 버전 {policy.version} · 저장본 {policy.revision}
          </summary>
          <p className="whitespace-pre-wrap break-words py-2">{policy.body}</p>
        </details>
      )}
      {last && (
        <p>
          마지막 선택 · {decisions[last.decision]} · 버전 {last.version} · 저장본 {last.revision} ·{" "}
          {supportDate(last.recordedAt)}
        </p>
      )}
      {policy && applicant && (
        <p>현재 게시본 선택 · {currentDecision ? decisions[currentDecision] : "미선택"}</p>
      )}
      {applicant && (
        <div className="flex flex-wrap gap-2">
          {policy && currentDecision !== "agreed" && (
            <Button
              type="button"
              variant="outline"
              disabled={mutation.pending}
              onClick={() => save("agreed", policy)}
            >
              이 버전에 동의
            </Button>
          )}
          {policy && currentDecision !== "declined" && currentDecision !== "agreed" && (
            <Button
              type="button"
              variant="outline"
              disabled={mutation.pending}
              onClick={() => save("declined", policy)}
            >
              이 버전에 동의하지 않음
            </Button>
          )}
          {last?.decision === "agreed" && (
            <Button
              type="button"
              variant="outline"
              disabled={mutation.pending}
              onClick={() => save("withdrawn", last)}
            >
              버전 {last.version} 동의 철회
            </Button>
          )}
        </div>
      )}
      <SupportFeedback {...mutation} />
      {mutation.error && (
        <Button type="button" variant="outline" onClick={reload}>
          최신 약관과 선택 다시 불러오기
        </Button>
      )}
    </article>
  );
}
