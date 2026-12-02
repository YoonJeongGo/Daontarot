
CREATE TABLE public.booking_cancel_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL CHECK (event_type IN ('booking_cancel_success','booking_cancel_failure')),
  booking_id uuid NOT NULL,
  was_paid boolean NOT NULL,
  refund_policy text,
  refund_amount integer,
  failure_message text,
  duration_ms integer NOT NULL,
  source text NOT NULL,
  occurred_at timestamptz NOT NULL,
  user_id uuid,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_booking_cancel_events_booking ON public.booking_cancel_events (booking_id);
CREATE INDEX idx_booking_cancel_events_occurred_at ON public.booking_cancel_events (occurred_at DESC);

GRANT ALL ON public.booking_cancel_events TO service_role;

ALTER TABLE public.booking_cancel_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can read cancel events"
  ON public.booking_cancel_events
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));
