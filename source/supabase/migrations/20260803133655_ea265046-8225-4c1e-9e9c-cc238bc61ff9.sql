ALTER TABLE public.payment_webhook_events
  ADD COLUMN IF NOT EXISTS failure_stage text,
  ADD COLUMN IF NOT EXISTS error_code text,
  ADD COLUMN IF NOT EXISTS error_stack text,
  ADD COLUMN IF NOT EXISTS response_status integer,
  ADD COLUMN IF NOT EXISTS duration_ms integer,
  ADD COLUMN IF NOT EXISTS error_detail jsonb;

CREATE INDEX IF NOT EXISTS payment_webhook_events_status_created_idx
  ON public.payment_webhook_events (status, created_at DESC);

CREATE INDEX IF NOT EXISTS payment_webhook_events_created_idx
  ON public.payment_webhook_events (created_at DESC);