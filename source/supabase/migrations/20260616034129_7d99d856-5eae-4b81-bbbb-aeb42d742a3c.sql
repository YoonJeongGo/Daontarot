
ALTER TABLE public.kakao_login_errors
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'unresolved',
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by UUID;

ALTER TABLE public.kakao_login_errors
  DROP CONSTRAINT IF EXISTS kakao_login_errors_status_check;
ALTER TABLE public.kakao_login_errors
  ADD CONSTRAINT kakao_login_errors_status_check CHECK (status IN ('unresolved','resolved'));

CREATE INDEX IF NOT EXISTS kakao_login_errors_status_idx
  ON public.kakao_login_errors (status, created_at DESC);

DROP POLICY IF EXISTS "Admins can update kakao errors" ON public.kakao_login_errors;
CREATE POLICY "Admins can update kakao errors"
  ON public.kakao_login_errors
  FOR UPDATE
  TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role = 'admin'));
