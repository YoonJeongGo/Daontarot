-- Schema freshness verification
-- Asserts that the latest expected columns/constraints exist on
-- public.user_preferences. Fails if a required migration has not been
-- applied to the target database, so CI catches "out of date" schemas
-- BEFORE the RLS verification step.
--
-- Add an entry here whenever a new migration changes the shape that
-- application code or RLS verification depends on.
--
-- On failure, this script prints:
--   * expected schema version (the latest migration baked into this file)
--   * actual schema version (from supabase_migrations.schema_migrations)
--   * a diff summary listing every missing/mismatched item
--   * for each missing item, the migration version+filename that introduces it
--   * a deduped "migrations to apply" list (the exact filenames to run)
-- so you can immediately tell which migration(s) need to be applied.
--
-- IMPORTANT: bump EXPECTED_SCHEMA_VERSION below whenever you add a new
-- migration that this script's assertions depend on. The value is the
-- migration filename prefix (the timestamp), e.g. '20260617102414'.

DO $$
DECLARE
  v_count int;
  v_col text;
  v_data_type text;
  v_expected_version text := '20260617102414';
  v_actual_version   text;
  v_issues text[] := ARRAY[]::text[];
  v_needed_migrations text[] := ARRAY[]::text[];
  v_mig text;
  v_has_migrations_table bool;
  -- Each column → (version, filename) of the migration that introduces it.
  -- Keep this list in sync with supabase/migrations/.
  v_col_names text[] := ARRAY[
    'id',
    'user_id',
    'booking_email_enabled',
    'marketing_email_enabled',
    'reading_email_enabled',
    'admin_timezone_notice_default_open',
    'admin_kakao_error_filters',
    'created_at',
    'updated_at'
  ];
  v_col_migs text[] := ARRAY[
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260501070220_c8d041dd-10c2-4558-8d0d-6b0762c959fe.sql',
    '20260617102414_9f5c3448-df92-4271-b861-e9386dcdd7b0.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql',
    '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql'
  ];
  -- Migrations that introduce each non-column requirement.
  c_mig_user_prefs_table     constant text := '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql';
  c_mig_user_prefs_unique    constant text := '20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql';
  c_mig_kakao_errors_table   constant text := '20260615094516_334ef8ec-8cf6-431a-a4b6-15fe34531805.sql';
  c_mig_kakao_errors_status  constant text := '20260616034129_7d99d856-5eae-4b81-bbbb-aeb42d742a3c.sql';
  c_mig_filters_jsonb        constant text := '20260617102414_9f5c3448-df92-4271-b861-e9386dcdd7b0.sql';
  i int;
BEGIN
  -- Resolve the actual applied schema version (best-effort).
  SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'supabase_migrations'
      AND table_name = 'schema_migrations'
  ) INTO v_has_migrations_table;

  IF v_has_migrations_table THEN
    EXECUTE 'SELECT max(version) FROM supabase_migrations.schema_migrations'
      INTO v_actual_version;
  ELSE
    v_actual_version := '(supabase_migrations.schema_migrations not found)';
  END IF;

  -- Table exists
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'user_preferences' AND c.relkind = 'r';
  IF v_count <> 1 THEN
    v_issues := v_issues || format(
      'table public.user_preferences is missing  ← apply %s', c_mig_user_prefs_table);
    v_needed_migrations := v_needed_migrations || c_mig_user_prefs_table;
  ELSE
    -- Every required column exists
    FOR i IN 1 .. array_length(v_col_names, 1) LOOP
      v_col := v_col_names[i];
      v_mig := v_col_migs[i];
      SELECT count(*) INTO v_count
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'user_preferences'
        AND column_name = v_col;
      IF v_count <> 1 THEN
        v_issues := v_issues || format(
          'missing column: public.user_preferences.%I  ← apply %s', v_col, v_mig);
        v_needed_migrations := v_needed_migrations || v_mig;
      END IF;
    END LOOP;
  END IF;

  -- admin_kakao_error_filters must be jsonb (added by the per-admin filter migration)
  SELECT data_type INTO v_data_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'user_preferences'
    AND column_name = 'admin_kakao_error_filters';
  IF v_data_type IS NULL THEN
    -- already reported as missing column above
    NULL;
  ELSIF v_data_type <> 'jsonb' THEN
    v_issues := v_issues || format(
      'column type mismatch: public.user_preferences.admin_kakao_error_filters expected jsonb, got %s  ← apply %s',
      v_data_type, c_mig_filters_jsonb);
    v_needed_migrations := v_needed_migrations || c_mig_filters_jsonb;
  END IF;

  -- UNIQUE(user_id) so the upsert(onConflict=user_id) path works
  SELECT count(*) INTO v_count
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'user_preferences'
    AND c.contype = 'u'
    AND (
      SELECT array_agg(attname::text ORDER BY attname)
      FROM pg_attribute
      WHERE attrelid = t.oid AND attnum = ANY (c.conkey)
    ) = ARRAY['user_id'];
  IF v_count < 1 THEN
    v_issues := v_issues || format(
      'missing constraint: UNIQUE(user_id) on public.user_preferences (required for per-admin upsert)  ← apply %s',
      c_mig_user_prefs_unique);
    v_needed_migrations := v_needed_migrations || c_mig_user_prefs_unique;
  END IF;

  -- kakao_login_errors table (status filter feature) must also be present
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'kakao_login_errors' AND c.relkind = 'r';
  IF v_count <> 1 THEN
    v_issues := v_issues || format(
      'table public.kakao_login_errors is missing  ← apply %s', c_mig_kakao_errors_table);
    v_needed_migrations := v_needed_migrations || c_mig_kakao_errors_table;
  ELSE
    SELECT count(*) INTO v_count
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'kakao_login_errors'
      AND column_name = 'status';
    IF v_count <> 1 THEN
      v_issues := v_issues || format(
        'missing column: public.kakao_login_errors.status (status-filter migration not applied)  ← apply %s',
        c_mig_kakao_errors_status);
      v_needed_migrations := v_needed_migrations || c_mig_kakao_errors_status;
    END IF;
  END IF;

  -- Report
  IF array_length(v_issues, 1) IS NOT NULL THEN
    RAISE WARNING '──────────────────────────────────────────────────────────────';
    RAISE WARNING 'SCHEMA FRESHNESS CHECK FAILED';
    RAISE WARNING '  expected schema version: %', v_expected_version;
    RAISE WARNING '  actual schema version:   %', COALESCE(v_actual_version, '(none applied)');
    IF v_has_migrations_table
       AND v_actual_version IS NOT NULL
       AND v_actual_version < v_expected_version THEN
      RAISE WARNING '  → database is BEHIND expected version. Apply pending migrations.';
    ELSIF v_has_migrations_table
       AND v_actual_version IS NOT NULL
       AND v_actual_version > v_expected_version THEN
      RAISE WARNING '  → database is AHEAD of this script. Bump EXPECTED_SCHEMA_VERSION in scripts/verify-schema.sql.';
    END IF;
    RAISE WARNING 'Diff (% issue(s)):', array_length(v_issues, 1);
    FOR v_col IN SELECT unnest(v_issues) LOOP
      RAISE WARNING '  - %', v_col;
    END LOOP;
    -- Deduped, sorted list of migration filenames to apply.
    RAISE WARNING 'Migrations to apply (in order):';
    FOR v_mig IN
      SELECT DISTINCT m FROM unnest(v_needed_migrations) AS t(m) ORDER BY m
    LOOP
      RAISE WARNING '  • supabase/migrations/%', v_mig;
    END LOOP;
    RAISE WARNING 'Run: supabase db push   (or apply the files above manually)';
    RAISE WARNING '──────────────────────────────────────────────────────────────';
    RAISE EXCEPTION 'SCHEMA: % freshness issue(s); expected version %, actual %',
      array_length(v_issues, 1), v_expected_version, COALESCE(v_actual_version, '(none)');
  END IF;

  RAISE NOTICE 'OK: schema freshness assertions passed (version %)', v_expected_version;
END $$;