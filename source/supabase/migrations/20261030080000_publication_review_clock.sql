-- 155. Keep publication review confirmation stable across read-only countdown clocks.
-- The public preview retains serverTime. Only that transient nested clock is
-- excluded from the confirmation token; all other reviewed fields stay bound.
BEGIN;
CREATE OR REPLACE FUNCTION public.publication_get(_counselor_id uuid) RETURNS jsonb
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
 review:=jsonb_build_object('profile',preview #- '{trialFlash,serverTime}','weekly',weekly,'exceptions',exceptions,'approved',approved,'legacy',s.legacy_eligible,'revision',s.revision,'active',t.is_active);
 SELECT COALESCE(jsonb_agg(x.value ORDER BY x.id DESC),'[]') INTO history FROM
 (SELECT a.id,jsonb_build_object('id',a.id,'actorId',CASE WHEN adm THEN a.actor_id ELSE NULL END,
  'previousActive',a.previous_active,'nextActive',a.next_active,'reason',a.reason,'revision',a.revision,'createdAt',a.created_at) AS value
 FROM private.counselor_publication_audit a WHERE a.counselor_id=t.id ORDER BY a.id DESC LIMIT 20) x;
 RETURN jsonb_build_object('actorId',auth.uid(),'isAdmin',adm,'counselorId',t.id,'active',t.is_active,'revision',s.revision,
 'reviewToken',md5(review::text),'approvalState',CASE WHEN approved THEN 'approved' WHEN s.legacy_eligible THEN 'existing' ELSE 'missing' END,
 'profile',preview,'weekly',weekly,'exceptions',exceptions,'missing',missing,'history',history);
END $$;
REVOKE ALL ON FUNCTION public.publication_get(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.publication_get(uuid) TO authenticated;
COMMIT;

