export const onboardingLabels = {
  draft: "임시저장",
  submitted: "심사 접수",
  under_review: "심사 중",
  needs_information: "보완 요청",
  approved: "승인 · 프로필 공개 대기",
  rejected: "거절",
  withdrawn: "신청 철회",
} as const;
export type OnboardingStatus = keyof typeof onboardingLabels;
export type OnboardingDraft = {
  publicName: string;
  publicTitle: string;
  publicIntroduction: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  experience: string;
  address?: string | null;
  addressDetail?: string | null;
  hasConsultationOffice?: boolean | null;
  field: "tarot";
  method: "booking";
};
export const emptyOnboardingDraft: OnboardingDraft = {
  publicName: "",
  publicTitle: "",
  publicIntroduction: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  experience: "",
  field: "tarot",
  method: "booking",
};
export type OnboardingSummary = {
  id: string;
  publicName: string;
  status: OnboardingStatus;
  revision: number;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  counselorId: string | null;
  profileActive: boolean;
  contractExecuted: false;
  externalMessageSent: false;
};
export type OnboardingSaveReceipt = OnboardingSummary &
  Pick<OnboardingDraft, "hasConsultationOffice">;
export type OnboardingDetail = {
  application:
    | (OnboardingSummary & { draft: OnboardingDraft; submittedSnapshot: OnboardingDraft | null })
    | null;
  events: {
    id: number;
    action: string;
    actorRole: "applicant" | "admin";
    revision: number;
    previousStatus: OnboardingStatus | null;
    nextStatus: OnboardingStatus;
    note: string;
    createdAt: string;
  }[];
  existingCounselors: { id: string; name: string; active: boolean }[];
};
export type OnboardingPage = {
  items: OnboardingSummary[];
  total: number;
  page: number;
  size: number;
};
export type OnboardingConsentPurpose = "onboarding_message" | "onboarding_recording";
export type OnboardingConsentDecision = "agreed" | "declined" | "withdrawn";
export type OnboardingPolicyVersion = { documentId: string; revision: number; version: string };
export type OnboardingConsentRow = {
  purpose: OnboardingConsentPurpose;
  policy: (OnboardingPolicyVersion & { title: string; body: string }) | null;
  last:
    | (OnboardingPolicyVersion & {
        id: string;
        decision: OnboardingConsentDecision;
        recordedAt: string;
      })
    | null;
};
export type OnboardingConsentList = { items: OnboardingConsentRow[] };
