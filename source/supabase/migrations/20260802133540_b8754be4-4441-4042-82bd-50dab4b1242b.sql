-- 1. tarotist_availability: create if missing, with owner-scoped RLS
CREATE TABLE IF NOT EXISTS public.tarotist_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarotist_id uuid NOT NULL REFERENCES public.tarotists(id) ON DELETE CASCADE,
  day_of_week integer NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  slot_duration_min integer NOT NULL DEFAULT 30 CHECK (slot_duration_min BETWEEN 5 AND 240),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tarotist_availability_tarotist_idx
  ON public.tarotist_availability (tarotist_id, day_of_week);

GRANT SELECT ON public.tarotist_availability TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tarotist_availability TO authenticated;
GRANT ALL ON public.tarotist_availability TO service_role;

ALTER TABLE public.tarotist_availability ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.owns_tarotist(_tarotist_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tarotists t
    WHERE t.id = _tarotist_id AND t.user_id = _user_id
  );
$$;

DROP POLICY IF EXISTS "Active availability is viewable by everyone" ON public.tarotist_availability;
CREATE POLICY "Active availability is viewable by everyone"
ON public.tarotist_availability FOR SELECT
USING (
  is_active = true
  AND EXISTS (SELECT 1 FROM public.tarotists t WHERE t.id = tarotist_id AND t.is_active = true)
);

DROP POLICY IF EXISTS "Owners can view their availability" ON public.tarotist_availability;
CREATE POLICY "Owners can view their availability"
ON public.tarotist_availability FOR SELECT TO authenticated
USING (private.owns_tarotist(tarotist_id, auth.uid()) OR private.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Owners can insert their availability" ON public.tarotist_availability;
CREATE POLICY "Owners can insert their availability"
ON public.tarotist_availability FOR INSERT TO authenticated
WITH CHECK (private.owns_tarotist(tarotist_id, auth.uid()) OR private.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Owners can update their availability" ON public.tarotist_availability;
CREATE POLICY "Owners can update their availability"
ON public.tarotist_availability FOR UPDATE TO authenticated
USING (private.owns_tarotist(tarotist_id, auth.uid()) OR private.has_role(auth.uid(), 'admin'::app_role))
WITH CHECK (private.owns_tarotist(tarotist_id, auth.uid()) OR private.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Owners can delete their availability" ON public.tarotist_availability;
CREATE POLICY "Owners can delete their availability"
ON public.tarotist_availability FOR DELETE TO authenticated
USING (private.owns_tarotist(tarotist_id, auth.uid()) OR private.has_role(auth.uid(), 'admin'::app_role));

DROP TRIGGER IF EXISTS update_tarotist_availability_updated_at ON public.tarotist_availability;
CREATE TRIGGER update_tarotist_availability_updated_at
BEFORE UPDATE ON public.tarotist_availability
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Server-side booking price enforcement
CREATE OR REPLACE FUNCTION public.enforce_booking_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_price integer;
BEGIN
  -- Admins may set prices manually (refund/adjustment workflows)
  IF private.has_role(auth.uid(), 'admin'::app_role) THEN
    RETURN NEW;
  END IF;

  SELECT t.price_30min INTO v_price FROM public.tarotists t WHERE t.id = NEW.tarotist_id;
  IF v_price IS NULL THEN
    RAISE EXCEPTION 'Unknown tarotist for booking';
  END IF;

  NEW.price := v_price * GREATEST(1, COALESCE(NEW.duration_min, 30) / 30);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_booking_price_trg ON public.bookings;
CREATE TRIGGER enforce_booking_price_trg
BEFORE INSERT OR UPDATE OF price, tarotist_id, duration_min ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.enforce_booking_price();

-- 3. payment_settings: authenticated only
DROP POLICY IF EXISTS "Payment settings are viewable by everyone" ON public.payment_settings;
CREATE POLICY "Authenticated users can view active payment settings"
ON public.payment_settings FOR SELECT TO authenticated
USING (is_active = true);

REVOKE SELECT ON public.payment_settings FROM anon;