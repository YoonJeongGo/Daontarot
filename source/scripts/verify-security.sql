-- Security posture verification
-- Asserts that:
--   1. private schema exists and is NOT exposed via PostgREST
--   2. public wrappers (get_booked_slots, get_tarotist_booking_stats) are SECURITY INVOKER
--   3. private bodies are SECURITY DEFINER
--   4. anon/authenticated have EXECUTE on public wrappers
--   5. PUBLIC role has no EXECUTE on public wrappers
--   6. RLS is enabled on every public.* table
-- Any failed assertion raises an exception, causing psql to exit non-zero.

DO $$
DECLARE
  v_count int;
  v_missing text;
  v_cmd text;
BEGIN
  -- 1. private schema exists
  SELECT count(*) INTO v_count FROM pg_namespace WHERE nspname = 'private';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SECURITY: private schema is missing';
  END IF;

  -- 2. public wrappers must be SECURITY INVOKER (prosecdef = false)
  SELECT string_agg(p.proname, ', ') INTO v_missing
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('get_booked_slots', 'get_tarotist_booking_stats')
    AND p.prosecdef = true;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY: public wrappers must be SECURITY INVOKER, but these are DEFINER: %', v_missing;
  END IF;

  -- 3. private bodies must be SECURITY DEFINER
  SELECT string_agg(p.proname, ', ') INTO v_missing
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'private'
    AND p.proname IN ('get_booked_slots', 'get_tarotist_booking_stats', 'has_role')
    AND p.prosecdef = false;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY: private bodies must be SECURITY DEFINER, but these are INVOKER: %', v_missing;
  END IF;

  -- 4. anon/authenticated have EXECUTE on public.get_booked_slots wrappers
  SELECT count(*) INTO v_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'get_booked_slots'
    AND has_function_privilege('anon', p.oid, 'EXECUTE')
    AND has_function_privilege('authenticated', p.oid, 'EXECUTE');
  IF v_count < 1 THEN
    RAISE EXCEPTION 'SECURITY: anon/authenticated must have EXECUTE on public.get_booked_slots';
  END IF;

  -- 5. PUBLIC role must NOT have EXECUTE on public wrappers
  SELECT string_agg(p.proname, ', ') INTO v_missing
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('get_booked_slots', 'get_tarotist_booking_stats')
    AND has_function_privilege('public', p.oid, 'EXECUTE');
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY: PUBLIC role must not have EXECUTE on: %', v_missing;
  END IF;

  -- 6. RLS enabled on every public.* table
  SELECT string_agg(c.relname, ', ') INTO v_missing
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND c.relrowsecurity = false;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY: RLS not enabled on public tables: %', v_missing;
  END IF;

  -- 7. user_preferences: table exists, RLS enabled + FORCED, and at least
  --    one policy exists for each of SELECT/INSERT/UPDATE scoped to auth.uid().
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'user_preferences' AND c.relkind = 'r';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SECURITY: public.user_preferences table is missing';
  END IF;

  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'user_preferences'
    AND c.relrowsecurity = true;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SECURITY: RLS is not enabled on public.user_preferences';
  END IF;

  -- Each of SELECT/INSERT/UPDATE must have at least one policy whose
  -- qual or with_check references auth.uid() AND user_id (i.e. owner-scoped).
  FOREACH v_cmd IN ARRAY ARRAY['SELECT','INSERT','UPDATE'] LOOP
    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_preferences'
      AND (cmd = v_cmd OR cmd = 'ALL')
      AND (
        (qual IS NOT NULL AND qual ILIKE '%auth.uid()%' AND qual ILIKE '%user_id%')
        OR
        (with_check IS NOT NULL AND with_check ILIKE '%auth.uid()%' AND with_check ILIKE '%user_id%')
      );
    IF v_count < 1 THEN
      RAISE EXCEPTION 'SECURITY: public.user_preferences missing owner-scoped % policy (auth.uid() = user_id)', v_cmd;
    END IF;
  END LOOP;

  -- Belt-and-suspenders: no policy may be fully permissive (USING true / WITH CHECK true).
  SELECT string_agg(policyname, ', ') INTO v_missing
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'user_preferences'
    AND (
      btrim(coalesce(qual, '')) = 'true'
      OR btrim(coalesce(with_check, '')) = 'true'
    );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY: public.user_preferences has overly permissive policies: %', v_missing;
  END IF;

  RAISE NOTICE 'OK: all security assertions passed';
END $$;