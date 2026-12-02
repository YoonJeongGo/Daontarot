-- tarotists.user_id 컬럼 추가 (이전 마이그레이션에서 누락됨)
ALTER TABLE public.tarotists ADD COLUMN IF NOT EXISTS user_id uuid;
CREATE INDEX IF NOT EXISTS idx_tarotists_user_id ON public.tarotists(user_id);

-- 본인 통계 집계 함수
CREATE OR REPLACE FUNCTION public.get_tarotist_booking_stats(_tarotist_id uuid)
RETURNS TABLE(
  total_bookings bigint,
  paid_bookings bigint,
  completed_bookings bigint
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COUNT(*)::bigint AS total_bookings,
    COUNT(*) FILTER (WHERE status IN ('confirmed','completed'))::bigint AS paid_bookings,
    COUNT(*) FILTER (WHERE status = 'completed')::bigint AS completed_bookings
  FROM public.bookings
  WHERE tarotist_id = _tarotist_id
    AND EXISTS (
      SELECT 1 FROM public.tarotists t
      WHERE t.id = _tarotist_id AND t.user_id = auth.uid()
    );
$$;