CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  )
$$;

CREATE TABLE public.payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL,
  provider text NOT NULL DEFAULT 'default',
  event_type text NOT NULL,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'received',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_webhook_events_status_check CHECK (status IN ('received','processed','failed','ignored')),
  CONSTRAINT payment_webhook_events_unique_event UNIQUE (provider, event_id)
);

CREATE INDEX idx_payment_webhook_events_booking ON public.payment_webhook_events (booking_id);
CREATE INDEX idx_payment_webhook_events_created ON public.payment_webhook_events (created_at DESC);

GRANT ALL ON public.payment_webhook_events TO service_role;
GRANT SELECT ON public.payment_webhook_events TO authenticated;

ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view payment webhook events"
ON public.payment_webhook_events
FOR SELECT
TO authenticated
USING (public.has_role(auth.uid(), 'admin'::public.app_role));

CREATE TRIGGER update_payment_webhook_events_updated_at
BEFORE UPDATE ON public.payment_webhook_events
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
