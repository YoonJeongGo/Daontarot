-- SQL160: a separate opt-in synthetic dialogue. No seed, existing note update,
-- new recording, provider, consent change or retention change.
BEGIN;
CREATE TABLE private.synthetic_audio_dialogue_allowlist (
 booking_id uuid PRIMARY KEY REFERENCES private.synthetic_audio_allowlist(booking_id),
 enabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.synthetic_audio_dialogue_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.synthetic_audio_dialogue_allowlist FROM PUBLIC,anon,authenticated,service_role;

-- Keep every existing note byte/pointer/time intact while allowing the new
-- explicitly owned fixture's second immutable asset key.
DO $$ DECLARE constraint_name text; matches integer;
BEGIN
 SELECT count(*),min(conname) INTO matches,constraint_name FROM pg_constraint
 WHERE conrelid='private.audio_notes'::regclass AND contype='c'
 AND pg_get_constraintdef(oid) LIKE '%asset_key%' AND pg_get_constraintdef(oid) LIKE '%zira-synthetic-v1%';
 IF matches<>1 THEN RAISE EXCEPTION 'AUDIO_ASSET_CONSTRAINT_MISMATCH'; END IF;
 EXECUTE format('ALTER TABLE private.audio_notes DROP CONSTRAINT %I',constraint_name);
END $$;
ALTER TABLE private.audio_notes ADD CONSTRAINT audio_notes_ready_asset_check
 CHECK((state='ready' AND char_length(title) BETWEEN 1 AND 80
        AND asset_key IN('zira-synthetic-v1','dialogue-synthetic-v1') AND deleted_at IS NULL)
    OR(state<>'ready' AND title IS NULL AND asset_key IS NULL AND deleted_at IS NOT NULL));

CREATE FUNCTION public.attach_synthetic_audio_note_v2(_booking_id uuid,_title text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE ctx jsonb;view jsonb;dialogue boolean;
BEGIN
 -- The old RPC, request identity and sample remain authoritative for every
 -- booking that has not separately opted into the dialogue fixture.
 -- Read-lock the configuration before taking the note advisory lock, in the
 -- same order as the configuration's update trigger.
 SELECT enabled INTO dialogue FROM private.synthetic_audio_dialogue_allowlist WHERE booking_id=_booking_id FOR SHARE;
 ctx:=private.audio_note_context(_booking_id);
 IF dialogue IS DISTINCT FROM true THEN RETURN public.attach_synthetic_audio_note(_booking_id,_title,_request_id); END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 IF private.audio_note_cached(_booking_id,_request_id,'attach_dialogue_v1',jsonb_build_array(btrim(_title))) THEN RETURN private.audio_note_view(_booking_id);END IF;
 view:=private.audio_note_view(_booking_id);
 IF NOT (view->'consent'->>'mine')::boolean OR NOT (view->'consent'->>'peer')::boolean THEN RAISE EXCEPTION 'AUDIO_CONSENT_REQUIRED';END IF;
 IF EXISTS(SELECT 1 FROM private.audio_notes WHERE booking_id=_booking_id) THEN RAISE EXCEPTION 'AUDIO_TERMINAL_OR_EXISTS';END IF;
 INSERT INTO private.audio_notes(booking_id,customer_id,counselor_user_id,state,title,asset_key)
 VALUES(_booking_id,(ctx->>'customerId')::uuid,(ctx->>'counselorId')::uuid,'ready',btrim(_title),'dialogue-synthetic-v1');
 INSERT INTO public.audio_note_events(booking_id,kind) VALUES(_booking_id,'attached');
 RETURN private.audio_note_view(_booking_id);
END $$;

CREATE OR REPLACE FUNCTION public.authorize_audio_note(_booking_id uuid,_note_id uuid,_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE view jsonb:=private.audio_note_view(_booking_id);asset text;
BEGIN
 IF NOT (view->>'available')::boolean OR (view->'note'->>'id')::uuid IS DISTINCT FROM _note_id
 OR (view->'note'->>'revision')::integer IS DISTINCT FROM _revision THEN RAISE EXCEPTION 'AUDIO_UNAVAILABLE';END IF;
 SELECT asset_key INTO asset FROM private.audio_notes WHERE booking_id=_booking_id AND id=_note_id AND revision=_revision;
 IF asset IS NULL OR asset NOT IN('zira-synthetic-v1','dialogue-synthetic-v1') THEN RAISE EXCEPTION 'AUDIO_UNAVAILABLE';END IF;
 IF asset='dialogue-synthetic-v1' AND NOT EXISTS(SELECT 1 FROM private.synthetic_audio_dialogue_allowlist WHERE booking_id=_booking_id AND enabled)
 THEN RAISE EXCEPTION 'AUDIO_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('actorId',auth.uid(),'noteId',_note_id,'revision',_revision,'assetKey',asset,'expiresAt',view->'note'->>'expiresAt');
END $$;

CREATE FUNCTION private.audio_dialogue_allowlist_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF OLD.enabled AND NOT NEW.enabled THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||NEW.booking_id::text,0));
  IF EXISTS(SELECT 1 FROM private.audio_notes WHERE booking_id=NEW.booking_id AND asset_key='dialogue-synthetic-v1')
  THEN PERFORM private.audio_note_purge(NEW.booking_id,'withdrawn');END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER audio_dialogue_allowlist_changed AFTER UPDATE OF enabled ON private.synthetic_audio_dialogue_allowlist
 FOR EACH ROW EXECUTE FUNCTION private.audio_dialogue_allowlist_changed();
REVOKE ALL ON FUNCTION private.audio_dialogue_allowlist_changed() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.attach_synthetic_audio_note_v2(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.attach_synthetic_audio_note_v2(uuid,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
