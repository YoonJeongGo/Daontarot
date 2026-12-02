ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_provider text,
  ADD COLUMN IF NOT EXISTS payment_order_id text,
  ADD COLUMN IF NOT EXISTS payment_key text,
  ADD COLUMN IF NOT EXISTS payment_method_detail text,
  ADD COLUMN IF NOT EXISTS payment_receipt_url text;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_payment_order_id_key
  ON public.bookings (payment_order_id) WHERE payment_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_payment_key_key
  ON public.bookings (payment_key) WHERE payment_key IS NOT NULL;