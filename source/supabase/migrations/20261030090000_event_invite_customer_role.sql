-- The application's ordinary authenticated customer has the default `user` role.
-- Preserve SQL153 and its ledger; change only the existing customer predicate.
-- Staff/admin roles and every counselor binding still exclude customer actions.
BEGIN;
CREATE OR REPLACE FUNCTION private.event_invite_customer() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();
BEGIN
 IF EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=actor AND role::text<>'user')
 OR EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor)
 THEN RAISE EXCEPTION 'INVITE_CUSTOMER_REQUIRED';END IF;
 RETURN actor;
END $$;
-- CREATE OR REPLACE preserves the original OID and denied direct execute grants.
COMMIT;
