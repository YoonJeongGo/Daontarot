-- CM-0143-02: subjective post-date opinions, separate from likes and rankings.
-- Trial policy v1: KST target-day end, then 30 days; four versioned choices.
-- Windows are frozen on first publication. No client can change their deadline.
BEGIN;
CREATE TABLE private.intent_opinion_windows (
 post_id uuid PRIMARY KEY REFERENCES private.intent_posts(id),
 options_version text NOT NULL CHECK(options_version='trial-20261030-v1'),
 opens_at timestamptz NOT NULL, closes_at timestamptz NOT NULL,
 CHECK(closes_at>opens_at)
);
CREATE TABLE private.intent_opinions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid NOT NULL REFERENCES private.intent_opinion_windows(post_id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 choice text NOT NULL CHECK(choice IN ('matched','partly','different','unclear')),
 options_version text NOT NULL CHECK(options_version='trial-20261030-v1'),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), cancelled boolean NOT NULL DEFAULT false,
 hidden boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(post_id,actor_id)
);
CREATE TABLE private.intent_opinion_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, opinion_id uuid NOT NULL REFERENCES private.intent_opinions(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id), action text NOT NULL CHECK(action IN ('create','edit','cancel','restore','moderate_hide','moderate_restore')),
 previous_choice text, next_choice text, reason text, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON private.intent_opinions(post_id,hidden,cancelled);
CREATE INDEX ON private.intent_opinion_audit(opinion_id,id);
ALTER TABLE private.intent_opinion_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_opinions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_opinion_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.intent_opinion_windows,private.intent_opinions,private.intent_opinion_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.intent_opinion_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.intent_opinion_initialize() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.kind='prediction' AND NEW.first_published_at IS NOT NULL THEN
  INSERT INTO private.intent_opinion_windows(post_id,options_version,opens_at,closes_at)
  VALUES(NEW.id,'trial-20261030-v1',(NEW.target_date+1)::timestamp AT TIME ZONE 'Asia/Seoul',(NEW.target_date+31)::timestamp AT TIME ZONE 'Asia/Seoul')
  ON CONFLICT(post_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intent_opinion_initialize AFTER INSERT OR UPDATE OF first_published_at ON private.intent_posts FOR EACH ROW EXECUTE FUNCTION private.intent_opinion_initialize();
INSERT INTO private.intent_opinion_windows(post_id,options_version,opens_at,closes_at)
SELECT id,'trial-20261030-v1',(target_date+1)::timestamp AT TIME ZONE 'Asia/Seoul',(target_date+31)::timestamp AT TIME ZONE 'Asia/Seoul'
FROM private.intent_posts WHERE kind='prediction' AND first_published_at IS NOT NULL;

CREATE FUNCTION public.intent_opinion_get(_post_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p private.intent_posts; w private.intent_opinion_windows; own private.intent_opinions; checked_at timestamptz:=clock_timestamp(); counts jsonb; self_choice text; total integer;
BEGIN
 SELECT * INTO p FROM private.intent_posts WHERE id=_post_id;
 IF NOT FOUND OR p.kind<>'prediction' OR p.visibility<>'public' OR NOT private.intent_visible(p) OR NOT private.intent_enabled('prediction') THEN RAISE EXCEPTION 'OPINION_NOT_FOUND'; END IF;
 SELECT * INTO w FROM private.intent_opinion_windows WHERE post_id=p.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPINION_UNAVAILABLE'; END IF;
 SELECT * INTO own FROM private.intent_opinions WHERE post_id=p.id AND actor_id=auth.uid();
 SELECT count(*),jsonb_build_object('matched',count(*) FILTER(WHERE choice='matched'),'partly',count(*) FILTER(WHERE choice='partly'),'different',count(*) FILTER(WHERE choice='different'),'unclear',count(*) FILTER(WHERE choice='unclear'))
 INTO total,counts FROM private.intent_opinions WHERE post_id=p.id AND actor_id<>p.owner_id AND NOT hidden AND NOT cancelled;
 SELECT choice INTO self_choice FROM private.intent_opinions WHERE post_id=p.id AND actor_id=p.owner_id AND NOT hidden AND NOT cancelled;
 RETURN jsonb_build_object('postId',p.id,'optionsVersion',w.options_version,'opensAt',w.opens_at,'closesAt',w.closes_at,'serverNow',checked_at,
  'phase',CASE WHEN checked_at<w.opens_at THEN 'pending' WHEN checked_at>=w.closes_at THEN 'closed' ELSE 'open' END,
  'canWrite',auth.uid() IS NOT NULL AND checked_at>=w.opens_at AND checked_at<w.closes_at AND NOT COALESCE(own.hidden,false),
  'canCancel',auth.uid() IS NOT NULL AND checked_at>=w.opens_at AND checked_at<w.closes_at AND own.id IS NOT NULL AND NOT own.cancelled,
  'total',total,'counts',counts,'authorChoice',self_choice,
  'own',CASE WHEN own.id IS NULL THEN NULL ELSE jsonb_build_object('id',own.id,'choice',own.choice,'revision',own.revision,'cancelled',own.cancelled,'hidden',own.hidden,'authorSelf',own.actor_id=p.owner_id,'updatedAt',own.updated_at) END);
END $$;

CREATE FUNCTION public.intent_opinion_save(_post_id uuid,_choice text,_cancel boolean,_options_version text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); p private.intent_posts; w private.intent_opinion_windows; o private.intent_opinions; payload jsonb; cached jsonb; previous text; action_name text; checked_at timestamptz;
BEGIN
 IF _post_id IS NULL OR _cancel IS NULL OR _options_version IS DISTINCT FROM 'trial-20261030-v1' OR _expected_revision IS NULL OR _expected_revision<0 OR
    (_cancel AND _choice IS NOT NULL) OR (NOT _cancel AND (_choice IS NULL OR _choice NOT IN ('matched','partly','different','unclear'))) THEN RAISE EXCEPTION 'OPINION_INVALID'; END IF;
 payload:=jsonb_build_array(_post_id,_choice,_cancel,_options_version,_expected_revision);
 cached:=private.support_cached_request(_request_id,'intent_opinion_save',payload);
 -- Exact replay acknowledges a committed write; it never creates a late mutation.
 IF cached IS NOT NULL THEN RETURN cached; END IF;
 SELECT * INTO p FROM private.intent_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR p.kind<>'prediction' OR p.visibility<>'public' OR NOT private.intent_visible(p) OR NOT private.intent_enabled('prediction') THEN RAISE EXCEPTION 'OPINION_NOT_FOUND'; END IF;
 SELECT * INTO w FROM private.intent_opinion_windows WHERE post_id=p.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPINION_UNAVAILABLE'; END IF;
 SELECT * INTO o FROM private.intent_opinions WHERE post_id=p.id AND actor_id=actor FOR UPDATE;
 -- Transaction-start time is unsafe after either request/row lock has waited.
 checked_at:=clock_timestamp();
 IF checked_at<w.opens_at THEN RAISE EXCEPTION 'OPINION_NOT_OPEN'; END IF;
 IF checked_at>=w.closes_at THEN RAISE EXCEPTION 'OPINION_CLOSED'; END IF;
 IF o.id IS NULL THEN
  IF _cancel OR _expected_revision<>0 THEN RAISE EXCEPTION 'OPINION_CONFLICT'; END IF;
  INSERT INTO private.intent_opinions(post_id,actor_id,choice,options_version) VALUES(p.id,actor,_choice,w.options_version) RETURNING * INTO o;
  action_name:='create';
 ELSE
  IF o.revision<>_expected_revision THEN RAISE EXCEPTION 'OPINION_CONFLICT'; END IF;
  IF o.hidden AND NOT _cancel THEN RAISE EXCEPTION 'OPINION_HIDDEN'; END IF;
  IF _cancel AND o.cancelled THEN RAISE EXCEPTION 'OPINION_CONFLICT'; END IF;
  previous:=o.choice;
  action_name:=CASE WHEN _cancel THEN 'cancel' WHEN o.cancelled THEN 'restore' ELSE 'edit' END;
  UPDATE private.intent_opinions SET choice=CASE WHEN _cancel THEN choice ELSE _choice END,cancelled=_cancel,revision=revision+1,updated_at=checked_at WHERE id=o.id RETURNING * INTO o;
 END IF;
 INSERT INTO private.intent_opinion_audit(opinion_id,actor_id,action,previous_choice,next_choice) VALUES(o.id,actor,action_name,previous,CASE WHEN o.cancelled THEN NULL ELSE o.choice END);
 RETURN private.support_finish_request(_request_id,'intent_opinion_save',payload,jsonb_build_object('id',o.id,'revision',o.revision,'cancelled',o.cancelled));
END $$;

CREATE FUNCTION public.intent_opinion_admin_list(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE total integer; items jsonb;
BEGIN
 PERFORM private.support_require_admin();
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'OPINION_INVALID'; END IF;
 SELECT count(*) INTO total FROM private.intent_opinions;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'postId',o.post_id,'postTitle',p.title,'choice',o.choice,'authorSelf',o.actor_id=p.owner_id,'hidden',o.hidden,'cancelled',o.cancelled,'revision',o.revision,'updatedAt',o.updated_at,
 'postVisible',private.intent_visible(p) AND private.intent_enabled('prediction'),'lastReason',(SELECT reason FROM private.intent_opinion_audit WHERE opinion_id=o.id AND action IN ('moderate_hide','moderate_restore') ORDER BY id DESC LIMIT 1)) ORDER BY o.updated_at DESC,o.id),'[]') INTO items
 FROM (SELECT * FROM private.intent_opinions ORDER BY updated_at DESC,id LIMIT 20 OFFSET (_page-1)*20)o JOIN private.intent_posts p ON p.id=o.post_id;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.intent_opinion_audit(_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 PERFORM private.support_require_admin();
 IF NOT EXISTS(SELECT 1 FROM private.intent_opinions WHERE id=_id) THEN RAISE EXCEPTION 'OPINION_NOT_FOUND'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('action',action,'previousChoice',previous_choice,'nextChoice',next_choice,'reason',reason,'createdAt',created_at) ORDER BY id),'[]') INTO items FROM private.intent_opinion_audit WHERE opinion_id=_id;
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.intent_opinion_moderate(_id uuid,_hidden boolean,_reason text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin(); o private.intent_opinions; post_id_value uuid; payload jsonb; cached jsonb;
BEGIN
 IF _hidden IS NULL OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'OPINION_INVALID'; END IF;
 payload:=jsonb_build_array(_id,_hidden,btrim(_reason),_expected_revision);
 cached:=private.support_cached_request(_request_id,'intent_opinion_moderate',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
 SELECT post_id INTO post_id_value FROM private.intent_opinions WHERE id=_id; IF NOT FOUND THEN RAISE EXCEPTION 'OPINION_NOT_FOUND'; END IF;
 PERFORM 1 FROM private.intent_posts WHERE id=post_id_value FOR UPDATE;
 SELECT * INTO o FROM private.intent_opinions WHERE id=_id FOR UPDATE;
 IF o.revision<>_expected_revision THEN RAISE EXCEPTION 'OPINION_CONFLICT'; END IF;
 UPDATE private.intent_opinions SET hidden=_hidden,revision=revision+1,updated_at=clock_timestamp() WHERE id=o.id RETURNING * INTO o;
 INSERT INTO private.intent_opinion_audit(opinion_id,actor_id,action,previous_choice,next_choice,reason) VALUES(o.id,actor,CASE WHEN _hidden THEN 'moderate_hide' ELSE 'moderate_restore' END,o.choice,o.choice,btrim(_reason));
 RETURN private.support_finish_request(_request_id,'intent_opinion_moderate',payload,jsonb_build_object('id',o.id,'hidden',o.hidden,'revision',o.revision));
END $$;
REVOKE ALL ON FUNCTION private.intent_opinion_initialize() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.intent_opinion_get(uuid),public.intent_opinion_save(uuid,text,boolean,text,integer,uuid),public.intent_opinion_admin_list(integer),public.intent_opinion_audit(uuid),public.intent_opinion_moderate(uuid,boolean,text,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.intent_opinion_get(uuid) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.intent_opinion_save(uuid,text,boolean,text,integer,uuid),public.intent_opinion_admin_list(integer),public.intent_opinion_audit(uuid),public.intent_opinion_moderate(uuid,boolean,text,integer,uuid) TO authenticated;
COMMIT;
