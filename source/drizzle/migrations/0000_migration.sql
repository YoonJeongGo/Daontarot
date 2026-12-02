-- role_permissions: 로그인 사용자 전체 열람 → 관리자만 열람으로 제한
DROP POLICY IF EXISTS role_permissions_read_authenticated ON public.role_permissions;

CREATE POLICY role_permissions_read_admin
ON public.role_permissions
FOR SELECT
TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role));

-- my_permissions() 는 모든 로그인 사용자가 자기 권한만 조회할 수 있어야 하므로
-- SECURITY DEFINER 로 전환해 RLS 우회(본인 user_roles 기준으로만 반환)
CREATE OR REPLACE FUNCTION public.my_permissions()
RETURNS TABLE(permission text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT DISTINCT rp.permission
  FROM public.user_roles ur
  JOIN public.role_permissions rp ON rp.role = ur.role
  WHERE ur.user_id = auth.uid()
$function$;