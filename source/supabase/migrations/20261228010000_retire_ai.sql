-- Retire the two legacy products without deleting any account, reading or conversation.
BEGIN;
UPDATE private.ai_conversation_settings SET enabled = false, secret_hex = NULL WHERE singleton;
UPDATE private.ai_runtime_limits SET enabled = false WHERE singleton;
REVOKE ALL ON TABLE public.tarot_readings FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN
    SELECT oid::regprocedure FROM pg_catalog.pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname IN (
      'ai_create_room', 'ai_list_rooms', 'ai_get_room', 'ai_turn_status',
      'ai_claim_turn', 'ai_complete_turn', 'ai_end_turn', 'ai_delete_room',
      'claim_tarot_request', 'complete_tarot_request', 'fail_tarot_request',
      'list_own_tarot_history', 'delete_own_tarot_reading'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $$;

-- Keep the historical foreign keys and audit records. Hide retired entries from both catalogs.
UPDATE private.play_catalog SET enabled = false, visible = false WHERE category = 'ai';
CREATE OR REPLACE FUNCTION public.play_catalog_list(_manage boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
  IF _manage THEN PERFORM private.support_require_admin(); END IF;
  SELECT COALESCE(jsonb_agg(private.play_catalog_json(c,_manage) ORDER BY c.sort_order,c.key),'[]')
    INTO items FROM private.play_catalog c
    WHERE c.category <> 'ai' AND (_manage OR (c.enabled AND c.visible AND c.availability='ready'));
  RETURN jsonb_build_object('items',items);
END $$;
COMMIT;
