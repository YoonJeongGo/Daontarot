import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./questions";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (client as Rpc).rpc(name, args);
  if (result.error || result.data === null)
    throw new Error(v.questionError(result.error?.message ?? ""));
  return result.data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
export type ParticipationLeaders = {
  items: {
    counselorId: string;
    name: string;
    specialty: string;
    answerCount: number;
    authorCount: number;
    place: number;
  }[];
  days: number;
  minimumAuthors: number;
};
export const questionLeadersFn = createServerFn({ method: "GET" }).handler(async () =>
  call<ParticipationLeaders>(await publicClient(), "qna_participation_leaders"),
);
const listArgs = (v: v.QuestionFilters) => ({
  _query: v.query,
  _kind: v.kind,
  _access: v.access,
  _scope: v.scope,
  _sort: v.sort,
  _page: v.page,
});
export const listQuestionsFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.questionListSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.QuestionPage>(await publicClient(), "qna_list", listArgs(data)),
  );
export const listSignedQuestionsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionListSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.QuestionPage>(context.supabase, "qna_list", listArgs(data)),
  );
export const getQuestionFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.questionIdSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.QuestionDetail>(await publicClient(), "qna_get", { _question_id: data.questionId }),
  );
export const getSignedQuestionFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionIdSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.QuestionDetail>(context.supabase, "qna_get", { _question_id: data.questionId }),
  );
export const listQuestionCounselorsFn = createServerFn({ method: "GET" }).handler(async () =>
  call<v.QuestionCounselor[]>(await publicClient(), "qna_counselors"),
);
export const saveQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionSaveSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<v.Question>(context.supabase, "qna_save", {
      _question_id: d.questionId,
      _title: d.title,
      _body: d.body,
      _kind: d.kind,
      _options: d.options,
      _visibility: d.visibility,
      _recipient_id: d.recipientId,
      _anonymous: d.anonymous,
      _publish: d.publish,
      _revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const answerQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionAnswerSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ answerId: string }>(context.supabase, "qna_answer", {
      _question_id: d.questionId,
      _choice: d.choice,
      _body: d.body,
      _request_id: d.requestId,
    }),
  );
export const setQuestionStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionStatusSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ action: string }>(context.supabase, "qna_set_status", {
      _question_id: d.questionId,
      _action: d.action,
      _revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const reactQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionReactSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ liked: boolean }>(context.supabase, "qna_react", {
      _question_id: d.questionId,
      _liked: d.liked,
    }),
  );
export const reportQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionReportSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ reportId: string }>(context.supabase, "qna_report", {
      _question_id: d.questionId,
      _answer_id: d.answerId,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const listQuestionReportsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionPageSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.QuestionReports>(context.supabase, "qna_admin_reports", { _page: data.page }),
  );
export const inspectQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionInspectSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<v.QuestionDetail>(context.supabase, "qna_admin_inspect", {
      _question_id: d.questionId,
      _reason: d.reason,
    }),
  );
export const moderateQuestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.questionModerateSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ hidden: boolean }>(context.supabase, "qna_moderate", {
      _report_id: d.reportId,
      _hidden: d.hidden,
      _reason: d.reason,
      _revision: d.revision,
      _request_id: d.requestId,
    }),
  );
