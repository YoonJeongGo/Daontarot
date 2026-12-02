export type CleanupAlertEmailInput = {
  logId: string;
  durationMs: number;
  thresholdMs: number;
  source: string;
  deletedProcessed: number;
  deletedFailed: number;
  processedCutoff: string;
  failedCutoff: string;
  occurredAt: string;
  dashboardUrl?: string;
};

export type CleanupAlertEmailResult = {
  ok: boolean;
  sent: number;
  skipped?: "disabled" | "no_recipients" | "already_sent" | "no_email_provider";
  error?: string;
};
