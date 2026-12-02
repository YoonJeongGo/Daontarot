CREATE TABLE public.kakao_login_errors (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  stage TEXT NOT NULL,
  code TEXT NOT NULL,
  message TEXT,
  detail JSONB,
  user_agent TEXT,
  ip TEXT,
  referer TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.kakao_login_errors TO authenticated;
GRANT ALL ON public.kakao_login_errors TO service_role;

ALTER TABLE public.kakao_login_errors ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view kakao login errors"
  ON public.kakao_login_errors
  FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role = 'admin'::public.app_role
  ));

CREATE INDEX kakao_login_errors_created_at_idx
  ON public.kakao_login_errors (created_at DESC);
