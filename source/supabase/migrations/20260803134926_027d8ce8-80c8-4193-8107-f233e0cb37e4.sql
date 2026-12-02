
-- 기본 보관 기간 설정값 (성공 30일, 실패 90일)
INSERT INTO public.app_settings (key, value)
VALUES ('payment_webhook_retention', '{"processed_days": 30, "failed_days": 90}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 오래된 결제 웹훅 이벤트 정리 함수
CREATE OR REPLACE FUNCTION private.cleanup_payment_webhook_events()
RETURNS TABLE(deleted_processed integer, deleted_failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg jsonb;
  v_processed_days integer;
  v_failed_days integer;
  v_p integer := 0;
  v_f integer := 0;
BEGIN
  SELECT value INTO v_cfg FROM public.app_settings WHERE key = 'payment_webhook_retention';
  v_processed_days := GREATEST(1, COALESCE((v_cfg->>'processed_days')::int, 30));
  v_failed_days := GREATEST(1, COALESCE((v_cfg->>'failed_days')::int, 90));

  WITH d AS (
    DELETE FROM public.payment_webhook_events
    WHERE status = 'processed'
      AND created_at < now() - (v_processed_days || ' days')::interval
    RETURNING 1
  ) SELECT count(*)::int INTO v_p FROM d;

  WITH d AS (
    DELETE FROM public.payment_webhook_events
    WHERE status <> 'processed'
      AND created_at < now() - (v_failed_days || ' days')::interval
    RETURNING 1
  ) SELECT count(*)::int INTO v_f FROM d;

  RETURN QUERY SELECT v_p, v_f;
END;
$$;

REVOKE ALL ON FUNCTION private.cleanup_payment_webhook_events() FROM PUBLIC;

-- 관리자 전용 래퍼
CREATE OR REPLACE FUNCTION public.cleanup_payment_webhook_events()
RETURNS TABLE(deleted_processed integer, deleted_failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only admins can run webhook cleanup';
  END IF;
  RETURN QUERY SELECT * FROM private.cleanup_payment_webhook_events();
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_payment_webhook_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_payment_webhook_events() TO authenticated;
GRANT EXECUTE ON FUNCTION private.cleanup_payment_webhook_events() TO service_role;
