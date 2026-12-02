CREATE TABLE public.admin_access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  path text NOT NULL,
  surface text NOT NULL DEFAULT 'admin',
  allowed boolean NOT NULL DEFAULT false,
  reason text,
  roles text[] NOT NULL DEFAULT '{}',
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON public.admin_access_events TO authenticated;
GRANT ALL ON public.admin_access_events TO service_role;

ALTER TABLE public.admin_access_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can log their own access events"
ON public.admin_access_events FOR INSERT TO authenticated
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Admins can read access events"
ON public.admin_access_events FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role));

CREATE INDEX idx_admin_access_events_created_at ON public.admin_access_events (created_at DESC);
CREATE INDEX idx_admin_access_events_user ON public.admin_access_events (user_id, created_at DESC);