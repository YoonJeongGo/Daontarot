CREATE TABLE public.payment_webhook_cleanup_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL DEFAULT 'manual',
  deleted_processed integer NOT NULL DEFAULT 0,
  deleted_failed integer NOT NULL DEFAULT 0,
  processed_days integer NOT NULL,
  failed_days integer NOT NULL,
  processed_cutoff timestamptz NOT NULL,
  failed_cutoff timestamptz NOT NULL,
  duration_ms integer NOT NULL DEFAULT 0,
  triggered_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.payment_webhook_cleanup_logs TO authenticated;
GRANT ALL ON public.payment_webhook_cleanup_logs TO service_role;

ALTER TABLE public.payment_webhook_cleanup_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view cleanup logs"
ON public.payment_webhook_cleanup_logs FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role));

CREATE INDEX idx_pwc_logs_created_at ON public.payment_webhook_cleanup_logs (created_at DESC);

CREATE OR REPLACE FUNCTION private.cleanup_payment_webhook_events(_source text DEFAULT 'manual')
RETURNS TABLE(deleted_processed integer, deleted_failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg jsonb;
  v_processed_days integer;
  v_failed_days integer;
  v_p integer := 0;
  v_f integer := 0;
  v_start timestamptz := clock_timestamp();
  v_now timestamptz := now();
BEGIN
  SELECT value INTO v_cfg FROM public.app_settings WHERE key = 'payment_webhook_retention';
  v_processed_days := GREATEST(1, COALESCE((v_cfg->>'processed_days')::int, 30));
  v_failed_days := GREATEST(1, COALESCE((v_cfg->>'failed_days')::int, 90));

  WITH d AS (
    DELETE FROM public.payment_webhook_events
    WHERE status = 'processed'
      AND created_at < v_now - (v_processed_days || ' days')::interval
    RETURNING 1
  ) SELECT count(*)::int INTO v_p FROM d;

  WITH d AS (
    DELETE FROM public.payment_webhook_events
    WHERE status <> 'processed'
      AND created_at < v_now - (v_failed_days || ' days')::interval
    RETURNING 1
  ) SELECT count(*)::int INTO v_f FROM d;

  INSERT INTO public.payment_webhook_cleanup_logs (
    source, deleted_processed, deleted_failed, processed_days, failed_days,
    processed_cutoff, failed_cutoff, duration_ms, triggered_by
  ) VALUES (
    COALESCE(_source, 'manual'), v_p, v_f, v_processed_days, v_failed_days,
    v_now - (v_processed_days || ' days')::interval,
    v_now - (v_failed_days || ' days')::interval,
    GREATEST(0, (EXTRACT(EPOCH FROM (clock_timestamp() - v_start)) * 1000)::int),
    auth.uid()
  );

  RETURN QUERY SELECT v_p, v_f;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_payment_webhook_events()
RETURNS TABLE(deleted_processed integer, deleted_failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only admins can run webhook cleanup';
  END IF;
  RETURN QUERY SELECT * FROM private.cleanup_payment_webhook_events('manual');
END;
$function$;