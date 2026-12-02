CREATE TABLE IF NOT EXISTS public.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role public.app_role NOT NULL,
  permission text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (role, permission)
);

GRANT SELECT ON public.role_permissions TO authenticated;
GRANT ALL ON public.role_permissions TO service_role;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "role_permissions_read_authenticated"
  ON public.role_permissions FOR SELECT TO authenticated USING (true);

INSERT INTO public.role_permissions (role, permission) VALUES
  ('admin', 'alerts.create'),
  ('admin', 'alerts.delete'),
  ('admin', 'alerts.status_change'),
  ('admin', 'alerts.revert'),
  ('admin', 'ops.view'),
  ('ops_viewer', 'ops.view')
ON CONFLICT (role, permission) DO NOTHING;

CREATE OR REPLACE FUNCTION private.has_permission(_user_id uuid, _permission text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role = ur.role
    WHERE ur.user_id = _user_id AND rp.permission = _permission
  )
$$;

CREATE OR REPLACE FUNCTION public.my_permissions()
RETURNS TABLE(permission text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT rp.permission
  FROM public.user_roles ur
  JOIN public.role_permissions rp ON rp.role = ur.role
  WHERE ur.user_id = auth.uid()
$$;

REVOKE ALL ON FUNCTION public.my_permissions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_permissions() TO authenticated;

-- 알림 접근 규칙을 작업별 권한으로 재작성
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='config_fallback_alerts' LOOP
    EXECUTE format('DROP POLICY %I ON public.config_fallback_alerts', p.policyname);
  END LOOP;
END $$;

CREATE POLICY "alerts_select_ops" ON public.config_fallback_alerts
  FOR SELECT TO authenticated
  USING (private.has_permission(auth.uid(), 'ops.view'));

CREATE POLICY "alerts_insert_permission" ON public.config_fallback_alerts
  FOR INSERT TO authenticated
  WITH CHECK (private.has_permission(auth.uid(), 'alerts.create'));

CREATE POLICY "alerts_update_permission" ON public.config_fallback_alerts
  FOR UPDATE TO authenticated
  USING (private.has_permission(auth.uid(), 'alerts.status_change'))
  WITH CHECK (private.has_permission(auth.uid(), 'alerts.status_change'));

CREATE POLICY "alerts_delete_permission" ON public.config_fallback_alerts
  FOR DELETE TO authenticated
  USING (private.has_permission(auth.uid(), 'alerts.delete'));

-- 상태 이력 열람: 운영 대시보드 열람 권한
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='config_fallback_alert_status_history' LOOP
    EXECUTE format('DROP POLICY %I ON public.config_fallback_alert_status_history', p.policyname);
  END LOOP;
END $$;

CREATE POLICY "alert_history_select_ops" ON public.config_fallback_alert_status_history
  FOR SELECT TO authenticated
  USING (private.has_permission(auth.uid(), 'ops.view'));

-- 운영 대시보드 이벤트 열람
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='ops_dashboard_events' LOOP
    EXECUTE format('DROP POLICY %I ON public.ops_dashboard_events', p.policyname);
  END LOOP;
END $$;

CREATE POLICY "ops_events_select_ops" ON public.ops_dashboard_events
  FOR SELECT TO authenticated
  USING (private.has_permission(auth.uid(), 'ops.view'));

-- 상태 역전환은 별도 권한 필요
CREATE OR REPLACE FUNCTION public.log_config_fallback_alert_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_rank_old integer;
  v_rank_new integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF auth.uid() IS NOT NULL THEN
      v_rank_old := CASE OLD.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'resolved' THEN 3 ELSE 0 END;
      v_rank_new := CASE NEW.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'resolved' THEN 3 ELSE 0 END;
      IF v_rank_new < v_rank_old AND NOT private.has_permission(auth.uid(), 'alerts.revert') THEN
        RAISE EXCEPTION '상태 되돌리기 권한이 없습니다';
      END IF;
      IF NOT private.has_permission(auth.uid(), 'alerts.status_change') THEN
        RAISE EXCEPTION '상태 변경 권한이 없습니다';
      END IF;
    END IF;

    IF NEW.status = 'resolved' AND NEW.resolved_at IS NULL THEN
      NEW.resolved_at := now();
    ELSIF NEW.status <> 'resolved' THEN
      NEW.resolved_at := NULL;
    END IF;
    NEW.updated_by := auth.uid();
    INSERT INTO public.config_fallback_alert_status_history (alert_id, from_status, to_status, note, changed_by)
    VALUES (NEW.id, OLD.status, NEW.status, NEW.status_note, auth.uid());
  END IF;
  RETURN NEW;
END;
$function$;