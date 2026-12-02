-- Helper functions in private schema
CREATE OR REPLACE FUNCTION private.is_booking_customer(_booking_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.id = _booking_id AND b.user_id = _user_id
  );
$$;

CREATE OR REPLACE FUNCTION private.is_booking_tarotist(_booking_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.bookings b
    JOIN public.tarotists t ON t.id = b.tarotist_id
    WHERE b.id = _booking_id AND t.user_id = _user_id
  );
$$;

CREATE OR REPLACE FUNCTION private.booking_is_confirmed(_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.id = _booking_id AND b.status = 'confirmed'
  );
$$;

-- 1. CREATE TABLE
CREATE TABLE public.consultation_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('customer', 'tarotist')),
  question text NOT NULL DEFAULT '',
  cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  result_summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, author_role)
);

CREATE INDEX idx_consultation_notes_booking ON public.consultation_notes(booking_id);

-- 2. GRANT
GRANT SELECT, INSERT, UPDATE, DELETE ON public.consultation_notes TO authenticated;
GRANT ALL ON public.consultation_notes TO service_role;

-- 3. RLS
ALTER TABLE public.consultation_notes ENABLE ROW LEVEL SECURITY;

-- 4. POLICIES
-- SELECT: customer or tarotist of the booking, or admin
CREATE POLICY "Participants can view consultation notes"
  ON public.consultation_notes FOR SELECT
  TO authenticated
  USING (
    private.is_booking_customer(booking_id, auth.uid())
    OR private.is_booking_tarotist(booking_id, auth.uid())
    OR private.has_role(auth.uid(), 'admin'::app_role)
  );

-- INSERT: only your own role's note for your booking, only when confirmed
CREATE POLICY "Participants can insert their role's note"
  ON public.consultation_notes FOR INSERT
  TO authenticated
  WITH CHECK (
    private.booking_is_confirmed(booking_id)
    AND (
      (author_role = 'customer' AND private.is_booking_customer(booking_id, auth.uid()))
      OR (author_role = 'tarotist' AND private.is_booking_tarotist(booking_id, auth.uid()))
    )
  );

-- UPDATE: only your own role's note for your booking, only when confirmed
CREATE POLICY "Participants can update their role's note"
  ON public.consultation_notes FOR UPDATE
  TO authenticated
  USING (
    private.booking_is_confirmed(booking_id)
    AND (
      (author_role = 'customer' AND private.is_booking_customer(booking_id, auth.uid()))
      OR (author_role = 'tarotist' AND private.is_booking_tarotist(booking_id, auth.uid()))
    )
  )
  WITH CHECK (
    (author_role = 'customer' AND private.is_booking_customer(booking_id, auth.uid()))
    OR (author_role = 'tarotist' AND private.is_booking_tarotist(booking_id, auth.uid()))
  );

-- Admin updates/deletes
CREATE POLICY "Admins manage all consultation notes"
  ON public.consultation_notes FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));

-- updated_at trigger
CREATE TRIGGER update_consultation_notes_updated_at
  BEFORE UPDATE ON public.consultation_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
