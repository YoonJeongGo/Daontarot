ALTER TABLE public.booking_cancel_events
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS booking_cancel_events_idempotency_key_uniq
  ON public.booking_cancel_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;