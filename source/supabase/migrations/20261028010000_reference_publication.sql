-- 115. Explicit, reviewed publication. Approval and public trading remain separate.
CREATE TABLE private.counselor_publication_state (
 counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 legacy_eligible boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO private.counselor_publication_state(counselor_id,legacy_eligible)
 SELECT id,is_active FROM public.tarotists;
CREATE TABLE private.counselor_publication_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 previous_active boolean NOT NULL,next_active boolean NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 1000),
 revision integer NOT NULL,public_snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.counselor_publication_audit(counselor_id,id DESC);
CREATE TABLE private.counselor_publication_requests (
 actor_id uuid NOT NULL,request_id uuid NOT NULL,payload jsonb NOT NULL,response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id)
);
-- A one-use capability is private table data, never a caller-settable GUC.
CREATE TABLE private.counselor_publication_commands (
 transaction_id bigint NOT NULL,counselor_id uuid NOT NULL,actor_id uuid NOT NULL,next_active boolean NOT NULL,
 PRIMARY KEY(transaction_id,counselor_id)
);
ALTER TABLE private.counselor_publication_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_publication_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_publication_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_publication_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_publication_state,private.counselor_publication_audit,
 private.counselor_publication_requests,private.counselor_publication_commands FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.publication_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND NOT NEW.is_active THEN RETURN NEW; END IF;
 -- A trusted SQL migration without a JWT may seed data. API roles, including
 -- service_role and legacy SECURITY DEFINER RPCs, never obtain this exemption.
 IF auth.uid() IS NULL AND COALESCE(current_setting('role',true),'none') NOT IN ('anon','authenticated','service_role') THEN RETURN NEW; END IF;
 DELETE FROM private.counselor_publication_commands WHERE transaction_id=txid_current()
   AND counselor_id=NEW.id AND actor_id=auth.uid() AND next_active=NEW.is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'PUBLICATION_EXPLICIT_REQUIRED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER counselor_publication_guard BEFORE INSERT OR UPDATE OF is_active ON public.tarotists
 FOR EACH ROW EXECUTE FUNCTION private.publication_guard();
CREATE FUNCTION private.publication_initial_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $$
BEGIN INSERT INTO private.counselor_publication_state(counselor_id) VALUES(NEW.id) ON CONFLICT DO NOTHING; RETURN NEW; END $$;
CREATE TRIGGER counselor_publication_initial_state AFTER INSERT ON public.tarotists FOR EACH ROW EXECUTE FUNCTION private.publication_initial_state();

-- Only the historical identity row is visible through an existing relationship.
-- Private draft/intro/review materials still have their own guarded RPCs.
CREATE FUNCTION private.publication_existing_relationship(_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,private AS $$
 SELECT auth.uid() IS NOT NULL AND (private.has_role(auth.uid(),'admin') OR
 EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=_id AND t.user_id=auth.uid()) OR
 EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_id AND b.user_id=auth.uid()))
$$;
CREATE POLICY "Existing counselor relationship identity" ON public.tarotists FOR SELECT TO authenticated
 USING(private.publication_existing_relationship(id));

CREATE FUNCTION public.publication_get(_counselor_id uuid) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,private AS $$
DECLARE t public.tarotists; s private.counselor_publication_state; adm boolean; approved boolean;
 preview jsonb; weekly jsonb; exceptions jsonb; missing jsonb:='[]'; review jsonb; history jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'PUBLICATION_AUTH_REQUIRED'; END IF;
 adm:=private.has_role(auth.uid(),'admin');
 SELECT * INTO t FROM public.tarotists WHERE id=_counselor_id;
 IF NOT FOUND OR NOT(adm OR t.user_id=auth.uid()) THEN RAISE EXCEPTION 'PUBLICATION_NOT_FOUND'; END IF;
 SELECT * INTO s FROM private.counselor_publication_state WHERE counselor_id=t.id;
 approved:=EXISTS(SELECT 1 FROM private.counselor_applications a WHERE a.counselor_id=t.id AND a.status='approved');
 preview:=public.get_catalog_management(t.id)->'selected';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('day',a.day_of_week,'start',a.start_time,'end',a.end_time,'duration',a.slot_duration_min) ORDER BY a.day_of_week,a.start_time,a.id),'[]') INTO weekly
 FROM public.tarotist_availability a WHERE a.tarotist_id=t.id AND a.is_active;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('date',e.schedule_date,'kind',e.kind,'start',e.start_time,'end',e.end_time,'duration',e.slot_duration_min,'revision',e.revision) ORDER BY e.schedule_date,e.id),'[]') INTO exceptions
 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=t.id AND e.is_active AND e.schedule_date>=CURRENT_DATE;
 IF NOT(approved OR COALESCE(s.legacy_eligible,false)) THEN missing:=missing||'"승인된 입점 신청"'::jsonb; END IF;
 IF length(btrim(COALESCE(t.name,'')))=0 THEN missing:=missing||'"공개 이름"'::jsonb; END IF;
 IF length(btrim(COALESCE(t.title,'')))=0 THEN missing:=missing||'"소개 제목"'::jsonb; END IF;
 IF length(btrim(COALESCE(preview->>'introduction','')))=0 THEN missing:=missing||'"소개 본문"'::jsonb; END IF;
 IF t.price_30min IS NULL OR t.price_30min<=0 THEN missing:=missing||'"상담 가격"'::jsonb; END IF;
 IF preview->'fields' IS DISTINCT FROM '["tarot"]'::jsonb OR preview->'methods' IS DISTINCT FROM '["booking"]'::jsonb THEN missing:=missing||'"타로·예약 상담"'::jsonb; END IF;
 review:=jsonb_build_object('profile',preview,'weekly',weekly,'exceptions',exceptions,'approved',approved,'legacy',s.legacy_eligible,'revision',s.revision,'active',t.is_active);
 SELECT COALESCE(jsonb_agg(x.value ORDER BY x.id DESC),'[]') INTO history FROM
 (SELECT a.id,jsonb_build_object('id',a.id,'actorId',CASE WHEN adm THEN a.actor_id ELSE NULL END,
  'previousActive',a.previous_active,'nextActive',a.next_active,'reason',a.reason,'revision',a.revision,'createdAt',a.created_at) AS value
 FROM private.counselor_publication_audit a WHERE a.counselor_id=t.id ORDER BY a.id DESC LIMIT 20) x;
 RETURN jsonb_build_object('actorId',auth.uid(),'isAdmin',adm,'counselorId',t.id,'active',t.is_active,'revision',s.revision,
 'reviewToken',md5(review::text),'approvalState',CASE WHEN approved THEN 'approved' WHEN s.legacy_eligible THEN 'existing' ELSE 'missing' END,
 'profile',preview,'weekly',weekly,'exceptions',exceptions,'missing',missing,'history',history);
END $$;

CREATE FUNCTION public.publication_list(_query text DEFAULT '',_page integer DEFAULT 1) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,private AS $$
DECLARE total integer; items jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'PUBLICATION_FORBIDDEN'; END IF;
 IF _page NOT BETWEEN 1 AND 10000 OR length(_query)>100 THEN RAISE EXCEPTION 'PUBLICATION_INVALID'; END IF;
 SELECT count(*) INTO total FROM public.tarotists t WHERE strpos(lower(t.name),lower(btrim(_query)))>0;
 SELECT COALESCE(jsonb_agg(x.value ORDER BY x.name,x.id),'[]') INTO items FROM
 (SELECT t.id,t.name,jsonb_build_object('id',t.id,'name',t.name,'active',t.is_active,
 'approved',EXISTS(SELECT 1 FROM private.counselor_applications a WHERE a.counselor_id=t.id AND a.status='approved')) value
 FROM public.tarotists t WHERE strpos(lower(t.name),lower(btrim(_query)))>0 ORDER BY t.name,t.id LIMIT 20 OFFSET ((_page-1)*20)) x;
 RETURN jsonb_build_object('items',items,'page',_page,'total',total);
END $$;

CREATE FUNCTION public.publication_set_state(_counselor_id uuid,_active boolean,_expected_revision integer,
 _review_token text,_reason text,_confirmed boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $$
DECLARE t public.tarotists; current_view jsonb; payload jsonb; previous private.counselor_publication_requests; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'PUBLICATION_FORBIDDEN'; END IF;
 IF _counselor_id IS NULL OR _active IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR
 _review_token IS NULL OR length(_review_token)<>32 OR _request_id IS NULL OR length(btrim(COALESCE(_reason,''))) NOT BETWEEN 5 AND 1000 THEN RAISE EXCEPTION 'PUBLICATION_INVALID'; END IF;
 IF _confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'PUBLICATION_CONFIRM_REQUIRED'; END IF;
 payload:=jsonb_build_object('id',_counselor_id,'active',_active,'revision',_expected_revision,'reviewToken',_review_token,'reason',btrim(_reason));
 PERFORM pg_advisory_xact_lock(hashtextextended('publication-request:'||auth.uid()::text||':'||_request_id::text,0));
 SELECT * INTO previous FROM private.counselor_publication_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
 IF FOUND THEN
  IF previous.payload<>payload THEN RAISE EXCEPTION 'PUBLICATION_REQUEST_CONFLICT'; END IF;
  RETURN previous.response;
 END IF;
 -- Use the booking policy and catalog writer locks before reading reviewed data.
 PERFORM private.lock_tarotist_booking_policy(_counselor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||_counselor_id::text,0));
 SELECT * INTO t FROM public.tarotists WHERE id=_counselor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PUBLICATION_NOT_FOUND'; END IF;
 PERFORM 1 FROM private.counselor_publication_state WHERE counselor_id=t.id FOR UPDATE;
 current_view:=public.publication_get(t.id);
 IF (current_view->>'revision')::integer<>_expected_revision OR current_view->>'reviewToken'<>_review_token THEN RAISE EXCEPTION 'PUBLICATION_CONFLICT'; END IF;
 IF _active AND jsonb_array_length(current_view->'missing')>0 THEN RAISE EXCEPTION 'PUBLICATION_INCOMPLETE'; END IF;
 IF t.is_active IS DISTINCT FROM _active THEN
  INSERT INTO private.counselor_publication_commands VALUES(txid_current(),t.id,auth.uid(),_active);
  UPDATE public.tarotists SET is_active=_active WHERE id=t.id;
  UPDATE private.counselor_publication_state SET revision=revision+1,updated_at=now() WHERE counselor_id=t.id;
  INSERT INTO private.counselor_publication_audit(counselor_id,actor_id,previous_active,next_active,reason,revision,public_snapshot)
   VALUES(t.id,auth.uid(),t.is_active,_active,btrim(_reason),_expected_revision+1,current_view->'profile');
 END IF;
 result:=public.publication_get(t.id);
 INSERT INTO private.counselor_publication_requests(actor_id,request_id,payload,response) VALUES(auth.uid(),_request_id,payload,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.publication_guard(),private.publication_initial_state(),private.publication_existing_relationship(uuid),
 public.publication_get(uuid),public.publication_list(text,integer),public.publication_set_state(uuid,boolean,integer,text,text,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.publication_existing_relationship(uuid),public.publication_get(uuid),public.publication_list(text,integer),
 public.publication_set_state(uuid,boolean,integer,text,text,boolean,uuid) TO authenticated;
