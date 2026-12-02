-- REVIEW REQUIRED; not applied to any connected environment by this handoff.
-- Deploy this migration with the consultation notification code change.

DROP POLICY IF EXISTS "Admins manage all consultation notes" ON public.consultation_notes;
DROP POLICY IF EXISTS "Participants can view consultation notes" ON public.consultation_notes;
CREATE POLICY "Participants can view consultation notes"
ON public.consultation_notes FOR SELECT TO authenticated
USING (
  private.is_booking_customer(booking_id, auth.uid())
  OR private.is_booking_tarotist(booking_id, auth.uid())
);

-- Serialize against booking completion/cancellation and reject role/booking
-- reassignment. This also protects direct table writes, not only server calls.
CREATE OR REPLACE FUNCTION private.guard_consultation_note_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_customer uuid;
  v_tarotist uuid;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.booking_id IS DISTINCT FROM OLD.booking_id
    OR NEW.author_role IS DISTINCT FROM OLD.author_role) THEN
    RAISE EXCEPTION 'consultation note ownership is immutable' USING ERRCODE = '42501';
  END IF;
  SELECT b.user_id, t.user_id, b.status::text
    INTO v_customer, v_tarotist, v_status
    FROM public.bookings b LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
    WHERE b.id = NEW.booking_id FOR SHARE OF b;
  IF v_status IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'only confirmed bookings accept consultation notes' USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NULL OR NOT COALESCE((
    (NEW.author_role = 'customer' AND auth.uid() = v_customer)
    OR (NEW.author_role = 'tarotist' AND auth.uid() = v_tarotist)
  ), false) THEN
    RAISE EXCEPTION 'consultation participant required' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_consultation_note_write() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_consultation_note_write
BEFORE INSERT OR UPDATE ON public.consultation_notes
FOR EACH ROW EXECUTE FUNCTION private.guard_consultation_note_write();

CREATE OR REPLACE FUNCTION private.notify_consultation_note_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_recipient uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.question IS NOT DISTINCT FROM OLD.question
    AND NEW.cards IS NOT DISTINCT FROM OLD.cards
    AND NEW.result_summary IS NOT DISTINCT FROM OLD.result_summary THEN
    RETURN NEW;
  END IF;
  SELECT CASE WHEN NEW.author_role = 'customer' THEN t.user_id ELSE b.user_id END
    INTO v_recipient FROM public.bookings b
    LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
    WHERE b.id = NEW.booking_id;
  IF v_recipient IS NOT NULL AND v_recipient IS DISTINCT FROM auth.uid() THEN
    INSERT INTO public.notifications(user_id, booking_id, type, title, body)
    VALUES(v_recipient, NEW.booking_id, 'consultation_note',
      '상담 기록이 업데이트되었어요', '상담 진행 화면에서 확인하세요.');
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.notify_consultation_note_change() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER notify_consultation_note_change
AFTER INSERT OR UPDATE ON public.consultation_notes
FOR EACH ROW EXECUTE FUNCTION private.notify_consultation_note_change();

-- Existing history created this bucket public; object SELECT policies alone do
-- not protect a public bucket. Caller-owned storage policies remain in place.
UPDATE storage.buckets SET public = false, file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
WHERE id = 'avatars';
