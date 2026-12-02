
-- profiles: replace public SELECT with owner + admin
DROP POLICY IF EXISTS "Profiles are viewable by everyone" ON public.profiles;
CREATE POLICY "Users can view their own profile"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Admins can view all profiles"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::app_role));
REVOKE SELECT ON public.profiles FROM anon;

-- app_settings: restrict SELECT to authenticated only
DROP POLICY IF EXISTS "App settings are viewable by everyone" ON public.app_settings;
CREATE POLICY "Authenticated users can view app settings"
  ON public.app_settings FOR SELECT
  TO authenticated
  USING (true);
REVOKE SELECT ON public.app_settings FROM anon;

-- kakao_login_errors: explicitly deny client INSERT/DELETE.
-- Server-side inserts use service_role which bypasses RLS.
CREATE POLICY "No client inserts on kakao_login_errors"
  ON public.kakao_login_errors FOR INSERT
  TO authenticated
  WITH CHECK (false);
CREATE POLICY "No client deletes on kakao_login_errors"
  ON public.kakao_login_errors FOR DELETE
  TO authenticated
  USING (false);
REVOKE INSERT, DELETE ON public.kakao_login_errors FROM anon, authenticated;
