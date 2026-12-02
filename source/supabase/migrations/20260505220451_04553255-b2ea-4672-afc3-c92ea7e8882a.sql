-- Revoke EXECUTE on internal trigger/utility SECURITY DEFINER functions from API roles.
-- These are only invoked by triggers and never via the PostgREST API.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user_preferences() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;

-- Tighten EXECUTE on data-access SECURITY DEFINER functions:
-- remove the broad PUBLIC grant and grant only the roles that actually need them.
REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) TO authenticated;

-- has_role must be callable by RLS evaluation as both anon and authenticated.
-- Remove the broad PUBLIC grant but keep role-specific grants.
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO anon, authenticated;