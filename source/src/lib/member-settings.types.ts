export type MemberPreferences = {
  bookingEmail: boolean;
  readingEmail: boolean;
  marketingEmail: boolean;
  revision: number;
  deliveryVerified: false;
};
export const withdrawalLabels = {
  requested: "신청 접수",
  reviewing: "검토 중",
  needs_information: "보완 요청",
  policy_hold: "검토 보류",
  rejected: "신청 거절",
  withdrawn: "본인이 신청 철회",
} as const;
export type WithdrawalStatus = keyof typeof withdrawalLabels;
export type WithdrawalRequest = {
  id: string;
  reason: string;
  status: WithdrawalStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletionExecuted: false;
  sessionRestrictionExecuted: false;
  retentionPolicyStatus: "unconfigured";
};
export type WithdrawalPage = {
  items: WithdrawalRequest[];
  total: number;
  page: number;
  size: number;
};
export type WithdrawalDetail = {
  request: WithdrawalRequest;
  isOwner: boolean;
  canReview: boolean;
  events: {
    id: number;
    actorRole: "owner" | "admin";
    action: "requested" | "supplemented" | "withdrawn" | "reviewed";
    previousStatus: WithdrawalStatus | null;
    nextStatus: WithdrawalStatus;
    note: string;
    createdAt: string;
  }[];
  disposition: Record<
    "profile" | "transactions" | "readings" | "messages" | "authAccount",
    "not_executed"
  >;
};
