DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'config_fallback_alerts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.config_fallback_alerts;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'config_fallback_alert_status_history'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.config_fallback_alert_status_history;
  END IF;
END
$$;