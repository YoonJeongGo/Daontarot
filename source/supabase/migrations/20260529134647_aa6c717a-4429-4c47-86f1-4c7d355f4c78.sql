
CREATE TABLE public.export_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  kind text NOT NULL,
  format text NOT NULL CHECK (format IN ('csv','pdf')),
  title text NOT NULL,
  filename text NOT NULL,
  content text NOT NULL,
  filters jsonb,
  row_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, DELETE ON public.export_history TO authenticated;
GRANT ALL ON public.export_history TO service_role;

ALTER TABLE public.export_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own export history"
ON public.export_history FOR SELECT
USING (auth.uid() = user_id);

CREATE POLICY "Users can create their own export history"
ON public.export_history FOR INSERT
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete their own export history"
ON public.export_history FOR DELETE
USING (auth.uid() = user_id);

CREATE INDEX idx_export_history_user_created
ON public.export_history(user_id, created_at DESC);
