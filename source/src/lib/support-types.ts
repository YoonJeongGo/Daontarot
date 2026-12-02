export type SupportTopic = "booking" | "account" | "error" | "onboarding" | "other";
export type SupportStatus = "open" | "in_progress" | "resolved" | "closed";
export type SupportDocumentKind = "faq" | "notice" | "policy";
export const counselorScreeningCategory = "상담사 심사 기준";
export type PublicScreeningArticle = Pick<SupportDocument, "id" | "title" | "body" | "revision">;
export type SupportAudience = "public" | "counselor";
export type SupportPurpose = "general" | "booking" | "onboarding";
export type SupportAction = "none" | "booking" | "inquiry" | "onboarding";
export const supportAudienceLabels = { public: "누구나", counselor: "상담사 업무" } as const;
export const supportPurposeLabels = {
  general: "일반 안내",
  booking: "예약·결제",
  onboarding: "입점 안내",
} as const;
export const supportActionLabels = {
  none: "연결 없음",
  booking: "예약하기",
  inquiry: "문의하기",
  onboarding: "입점 신청",
} as const;
export type SupportSettings = {
  hours: string | null;
  timezone: string;
  introduction: string | null;
  revision: number;
};
export type SupportPage<T> = { items: T[]; total: number; page: number; size: number };
export type SupportTicket = {
  id: string;
  topic: SupportTopic;
  subject: string;
  status: SupportStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export type SupportTickets = SupportPage<SupportTicket> & { canManage: boolean };
export type SupportTicketDetail = {
  ticket: SupportTicket;
  messages: { id: string; authorRole: "customer" | "staff"; body: string; createdAt: string }[];
  messageTotal: number;
  page: number;
  size: number;
  canManage: boolean;
  events: {
    id: string;
    action: string;
    previousStatus: SupportStatus | null;
    nextStatus: SupportStatus | null;
    createdAt: string;
  }[];
};
export type SupportDocument = {
  id: string;
  kind: SupportDocumentKind;
  category: string;
  title: string;
  body: string;
  version: string;
  revision: number;
  publicationRevision: number;
  publishedRevision: number | null;
  publishedAt: string | null;
  recordedAt: string;
  hasUnpublishedChanges: boolean;
  audience?: SupportAudience;
  purpose?: SupportPurpose;
  action?: SupportAction;
  sortOrder?: number;
};
export type SupportDocumentDetail = {
  document: SupportDocument;
  history: { revision: number; title: string; body: string; version: string; recordedAt: string }[];
};
export const supportTopicLabels: Record<SupportTopic, string> = {
  booking: "예약 관련",
  account: "계정 관련",
  error: "서비스 오류",
  onboarding: "상담사 입점 문의",
  other: "기타 문의",
};
export const supportStatusLabels: Record<SupportStatus, string> = {
  open: "접수",
  in_progress: "처리 중",
  resolved: "해결",
  closed: "종료",
};
export const supportDocumentLabels: Record<SupportDocumentKind, string> = {
  faq: "자주 묻는 질문",
  notice: "서비스 공지",
  policy: "정책 문서",
};
export const supportPolicyLabels: Record<string, string> = {
  terms: "이용약관",
  privacy: "개인정보 처리방침",
  marketing: "마케팅 정보 수신",
  onboarding_message: "상담사 입점 · 메시지 수신 동의",
  onboarding_recording: "상담사 입점 · 통화 녹취 동의",
  reviews: "후기 운영 정책",
  third_party: "제3자 제공",
  other: "기타 정책",
};
