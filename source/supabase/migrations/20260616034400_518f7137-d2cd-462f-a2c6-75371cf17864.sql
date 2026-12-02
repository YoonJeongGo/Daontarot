
CREATE INDEX IF NOT EXISTS kakao_login_errors_stage_idx ON public.kakao_login_errors USING btree (stage, created_at DESC);
CREATE INDEX IF NOT EXISTS kakao_login_errors_code_idx ON public.kakao_login_errors USING btree (code, created_at DESC);
