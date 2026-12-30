-- ISOLATED SYNTHETIC DATABASE ONLY. This script never borrows an existing admin.
-- Fixture preparation is separate (src/test/db/booking-db.ts); require its marker
-- and six synthetic account IDs before testing the seven actor contexts.
-- Execute with ON_ERROR_STOP. All successful writes are rolled back.
BEGIN;
DO $$
DECLARE
  customer_a uuid := '10000000-0000-4000-8000-000000000001';
  customer_b uuid := '10000000-0000-4000-8000-000000000002';
  assigned uuid := '10000000-0000-4000-8000-000000000003';
  unrelated uuid := '10000000-0000-4000-8000-000000000004';
  admin_id uuid := '10000000-0000-4000-8000-000000000005';
  ops_id uuid := '10000000-0000-4000-8000-000000000006';
  booking_id uuid := '30000000-0000-4000-8000-000000000001';
  actor uuid; fn text; n bigint; denied boolean;
  cash boolean:=to_regclass('private.cash_evidence') IS NOT NULL;
  reported boolean; amount integer;
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic fixture marker is required';
  END IF;
  IF (SELECT count(*) FROM auth.users WHERE id IN (customer_a,customer_b,assigned,unrelated,admin_id,ops_id)
      AND email LIKE 'synthetic-%@example.invalid') <> 6 THEN
    RAISE EXCEPTION 'BLOCKED: six synthetic fixture accounts are required';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=booking_id AND user_id=customer_a) THEN
    RAISE EXCEPTION 'BLOCKED: synthetic customer A booking is required';
  END IF;
  FOREACH fn IN ARRAY ARRAY[
    'public.get_booking_ops_stats(date,date,text[])','public.list_booking_ops_rows(date,date,text[],integer)',
    'public.list_unpaid_aging(integer)','public.my_permissions()','public.report_booking_deposit(uuid,text,text)',
    'public.set_booking_cancel_reason(uuid,text)','public.set_booking_payment_status(uuid,text,integer,text)',
    'public.cancel_booking(uuid)','public.decide_booking_reschedule(uuid,boolean)'
  ] LOOP
    IF cash AND fn='public.set_booking_payment_status(uuid,text,integer,text)' THEN
      IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE')
        OR has_function_privilege('authenticated',fn,'EXECUTE') THEN RAISE EXCEPTION 'Direct payment override granted'; END IF;
      CONTINUE;
    END IF;
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE')
      OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN RAISE EXCEPTION 'Incorrect execution grant: %',fn; END IF;
  END LOOP;
  FOREACH actor IN ARRAY ARRAY[customer_a,customer_b,assigned,unrelated,admin_id,ops_id] LOOP
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO n FROM public.bookings WHERE id=booking_id;
    IF n <> (CASE WHEN actor IN (customer_a,assigned,admin_id) THEN 1 ELSE 0 END) THEN RAISE EXCEPTION 'Incorrect booking read scope for %',actor; END IF;
    SELECT count(*) INTO n FROM public.list_booking_ops_rows('2099-01-01','2099-12-31',NULL,1000) WHERE id=booking_id;
    IF n <> (CASE WHEN actor IN (admin_id,ops_id) THEN 1 ELSE 0 END) THEN RAISE EXCEPTION 'Incorrect ops read scope for %',actor; END IF;
    IF actor <> admin_id THEN
      denied := false;
      BEGIN PERFORM public.set_booking_cancel_reason(booking_id,'synthetic'); EXCEPTION WHEN raise_exception THEN denied := SQLERRM='관리자만 취소 사유를 입력할 수 있습니다'; END;
      IF NOT denied THEN RAISE EXCEPTION 'Non-admin cancellation reason write accepted'; END IF;
      denied := false;
      BEGIN PERFORM public.set_booking_payment_status(booking_id,'paid',NULL,NULL); EXCEPTION
        WHEN insufficient_privilege THEN denied:=cash;
        WHEN raise_exception THEN denied := SQLERRM='관리자만 결제 상태를 변경할 수 있습니다'; END;
      IF NOT denied THEN RAISE EXCEPTION 'Non-admin payment write accepted'; END IF;
      denied := false;
      BEGIN INSERT INTO public.user_roles(user_id,role) VALUES(actor,'admin') ON CONFLICT DO NOTHING; EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
      IF NOT denied THEN RAISE EXCEPTION 'Non-admin self role escalation accepted'; END IF;
    END IF;
    IF actor <> customer_a THEN
      denied := false;
      BEGIN PERFORM public.report_booking_deposit(booking_id,'synthetic',NULL); EXCEPTION WHEN raise_exception OR insufficient_privilege THEN denied := SQLERRM='본인 예약만 입금 보고할 수 있습니다'; END;
      IF NOT denied THEN RAISE EXCEPTION 'Foreign deposit report accepted'; END IF;
    END IF;
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub','',true);
  SET LOCAL ROLE anon;
  denied := false;
  BEGIN PERFORM * FROM public.bookings; EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
  IF NOT denied THEN RAISE EXCEPTION 'Anonymous private booking access accepted'; END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub',customer_a::text,true);
  SET LOCAL ROLE authenticated;
  denied := false;
  BEGIN UPDATE public.bookings SET paid_at=now(),status='confirmed' WHERE id=booking_id; EXCEPTION WHEN raise_exception OR insufficient_privilege THEN denied := true; END;
  IF NOT denied THEN RAISE EXCEPTION 'Owner bypassed payment RPC'; END IF;
  PERFORM public.report_booking_deposit(booking_id,'synthetic',NULL);
  IF cash THEN
    SELECT deposit_reported_at IS NOT NULL AND paid_at IS NULL AND status='pending_payment' AND payment_status='unpaid',price
      INTO reported,amount FROM public.bookings WHERE id=booking_id;
    IF reported IS NOT TRUE THEN RAISE EXCEPTION 'Deposit report bypassed bank verification'; END IF;
    denied:=false;
    BEGIN PERFORM public.review_cash_booking(customer_a,booking_id,'verify',amount,'SYNTHETIC-TEST',true);
      EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
    IF NOT denied THEN RAISE EXCEPTION 'Customer accepted own deposit'; END IF;
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
    SET LOCAL ROLE authenticated;
    PERFORM public.review_cash_booking(admin_id,booking_id,'verify',amount,'SYNTHETIC-TEST',true);
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub',customer_a::text,true);
    SET LOCAL ROLE authenticated;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=booking_id AND status='confirmed' AND payment_status='paid' AND paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Own deposit did not persist paid and confirmed';
  END IF;
  PERFORM public.cancel_booking(booking_id);
  IF NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=booking_id AND status='cancelled' AND paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Own cancellation did not persist or erased paid history';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'PASS: seven synthetic actors, nine RPC grants, direct write denial and persisted own transitions';
END $$;

-- SQL152–154 permissions use the same in-memory synthetic actor fixture.
-- Installing only older migrations is insufficient; missing functions must fail.
DO $$
DECLARE fn text; actor uuid; denied boolean;
BEGIN
 IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';END IF;
 FOREACH fn IN ARRAY ARRAY[
 'public.event_invite_dashboard(uuid,text)','public.event_invite_issue(uuid,uuid)',
 'public.event_invite_observe_login(uuid,text,uuid,uuid)','public.event_invite_join(uuid,text,text,integer,uuid)',
 'public.event_invite_cancel(uuid,integer,text,uuid,boolean)','public.event_invite_revoke(uuid,integer,text,uuid,boolean)',
 'public.event_invite_admin(uuid,integer)',
 'public.intent_opinion_save(uuid,text,boolean,text,integer,uuid)','public.intent_opinion_admin_list(integer)',
 'public.intent_opinion_audit(uuid)','public.intent_opinion_moderate(uuid,boolean,text,integer,uuid)'
 ] LOOP
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN RAISE EXCEPTION 'Incorrect acceptance execution grant: %',fn;END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY['public.event_invite_visit(uuid,text,uuid)','public.intent_opinion_get(uuid)'] LOOP
  IF NOT has_function_privilege('anon',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Incorrect public capability grant: %',fn;END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY['private.event_invite_codes','private.event_invite_visits','private.event_invite_logins','private.event_invite_participations','private.event_invite_audit','private.intent_opinion_windows','private.intent_opinions','private.intent_opinion_audit'] LOOP
  IF has_table_privilege('authenticated',fn,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon',fn,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role',fn,'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'Direct acceptance table access widened: %',fn;END IF;
 END LOOP;
 fn:='private.review_elapsed_days(timestamptz,timestamptz,timestamptz)';
 IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Private elapsed helper execution widened';END IF;
 FOREACH actor IN ARRAY ARRAY['10000000-0000-4000-8000-000000000001'::uuid,'10000000-0000-4000-8000-000000000002'::uuid,'10000000-0000-4000-8000-000000000003'::uuid,'10000000-0000-4000-8000-000000000004'::uuid,'10000000-0000-4000-8000-000000000006'::uuid] LOOP
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  FOREACH fn IN ARRAY ARRAY[
    'SELECT public.event_invite_admin(''ffffffff-ffff-4fff-8fff-ffffffffffff'',1)',
    'SELECT public.event_invite_cancel(''ffffffff-ffff-4fff-8fff-ffffffffffff'',1,''합성 권한 검사'',''ffffffff-ffff-4fff-8fff-fffffffffffe'',true)',
    'SELECT public.event_invite_revoke(''ffffffff-ffff-4fff-8fff-ffffffffffff'',1,''합성 권한 검사'',''ffffffff-ffff-4fff-8fff-fffffffffffe'',true)',
    'SELECT public.intent_opinion_admin_list(1)',
    'SELECT public.intent_opinion_audit(''ffffffff-ffff-4fff-8fff-ffffffffffff'')',
    'SELECT public.intent_opinion_moderate(''ffffffff-ffff-4fff-8fff-ffffffffffff'',true,''합성 권한 검사'',1,''ffffffff-ffff-4fff-8fff-fffffffffffe'')'
  ] LOOP
   denied:=false;
   BEGIN EXECUTE fn;
   EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='SUPPORT_FORBIDDEN';END;
   IF NOT denied THEN RAISE EXCEPTION 'Non-admin acceptance operation allowed: %',fn;END IF;
  END LOOP;
  denied:=false;
  BEGIN PERFORM private.review_elapsed_days(now(),now(),now());
  EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
  IF NOT denied THEN RAISE EXCEPTION 'Caller executed private elapsed helper';END IF;
  RESET ROLE;
 END LOOP;
 RAISE NOTICE 'PASS: SQL152-154 grants, private table/helper denial, non-admin invitation/opinion inspection and mutation denial';
END $$;

-- SQL163. Same isolated fixture only: normal admin publication and owner save,
-- followed by private-data denial. The enclosing transaction rolls every row back.
DO $$
DECLARE
 fn text; actor uuid; denied boolean; video jsonb; record jsonb; own_context jsonb;
 customer_a uuid := '10000000-0000-4000-8000-000000000001';
 admin_id uuid := '10000000-0000-4000-8000-000000000005';
 execution_id uuid := gen_random_uuid();
BEGIN
 IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
  RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
 END IF;
 FOREACH fn IN ARRAY ARRAY[
  'public.video_choice_options()',
  'public.video_choice_link_save(uuid,text,integer,text,uuid)',
  'public.video_choice_context(uuid,text,uuid)',
  'public.video_choice_save_session(uuid,uuid,integer,text,integer,uuid,jsonb,integer,uuid)'
 ] LOOP
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE')
   OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN
   RAISE EXCEPTION 'Incorrect video choice execution grant: %',fn;
  END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY[
  'private.reject_choice_version_change()',
  'private.video_choice_available(private.video_catalog,text,integer,integer)',
  'private.play_choice_json(text,integer,jsonb)'
 ] LOOP
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
   OR has_function_privilege('service_role',fn,'EXECUTE') THEN
   RAISE EXCEPTION 'Private video choice helper execution widened: %',fn;
  END IF;
 END LOOP;
 IF has_table_privilege('anon','private.play_choice_versions','SELECT,INSERT,UPDATE,DELETE')
  OR has_table_privilege('authenticated','private.play_choice_versions','SELECT,INSERT,UPDATE,DELETE')
  OR has_table_privilege('service_role','private.play_choice_versions','SELECT,INSERT,UPDATE,DELETE') THEN
  RAISE EXCEPTION 'Direct immutable choice version access widened';
 END IF;
 PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
 PERFORM set_config('request.jwt.claims',json_build_object('sub',admin_id,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 IF jsonb_array_length(public.video_choice_options()->'items')<1 THEN RAISE EXCEPTION 'Missing normal choice options';END IF;
 video:=public.video_save(NULL,'합성 권한 검사 영상','롤백 전용 연결 검사','daon-synthetic-video-v1',true,0,'합성 권한 검사',gen_random_uuid());
 video:=public.video_choice_link_save((video->>'id')::uuid,'relationship',(video->>'revision')::integer,'합성 권한 검사',gen_random_uuid());
 video:=public.video_publish((video->>'id')::uuid,true,(video->>'revision')::integer,(video->>'publicationRevision')::integer,'합성 권한 검사',gen_random_uuid());
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',customer_a::text,true);
 PERFORM set_config('request.jwt.claims',json_build_object('sub',customer_a,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 record:=public.video_choice_save_session(NULL,(video->>'id')::uuid,(video->>'publicationRevision')::integer,
  'relationship',1,execution_id,'{"answers":[0,1,2]}',0,gen_random_uuid());
 own_context:=public.video_choice_context((video->>'id')::uuid,'relationship',(record->>'id')::uuid);
 IF own_context->>'actorId'<>customer_a::text OR own_context->'latestRecord'->>'id'<>record->>'id'
  OR own_context->'latestRecord'->'choice'->>'completed'<>'true' THEN
  RAISE EXCEPTION 'Normal owned video choice was not persisted';
 END IF;
 RESET ROLE;
 FOREACH actor IN ARRAY ARRAY[customer_a,'10000000-0000-4000-8000-000000000002'::uuid,
  '10000000-0000-4000-8000-000000000003'::uuid,'10000000-0000-4000-8000-000000000004'::uuid,
  admin_id,'10000000-0000-4000-8000-000000000006'::uuid] LOOP
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  IF actor<>admin_id THEN
   denied:=false;
   BEGIN PERFORM public.video_choice_options();EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='SUPPORT_FORBIDDEN';END;
   IF NOT denied THEN RAISE EXCEPTION 'Non-admin video choice option access allowed';END IF;
   denied:=false;
   BEGIN PERFORM public.video_choice_link_save((video->>'id')::uuid,NULL,(video->>'revision')::integer,'합성 권한 검사',gen_random_uuid());
   EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='SUPPORT_FORBIDDEN';END;
   IF NOT denied THEN RAISE EXCEPTION 'Non-admin video choice link mutation allowed';END IF;
  END IF;
  IF actor<>customer_a THEN
   denied:=false;
   BEGIN PERFORM public.video_choice_context((video->>'id')::uuid,'relationship',(record->>'id')::uuid);
   EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='PLAY_NOT_FOUND';END;
   IF NOT denied THEN RAISE EXCEPTION 'Foreign linked choice record read allowed';END IF;
   denied:=false;
   BEGIN PERFORM public.video_choice_save_session((record->>'id')::uuid,(video->>'id')::uuid,(video->>'publicationRevision')::integer,
    'relationship',1,execution_id,'{"answers":[1]}',(record->>'revision')::integer,gen_random_uuid());
   EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='PLAY_NOT_FOUND';END;
   IF NOT denied THEN RAISE EXCEPTION 'Foreign linked choice record write allowed';END IF;
   denied:=false;
   BEGIN PERFORM public.play_delete_session((record->>'id')::uuid,(record->>'revision')::integer,gen_random_uuid());
   EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='PLAY_NOT_FOUND';END;
   IF NOT denied THEN RAISE EXCEPTION 'Foreign linked choice record deletion allowed';END IF;
  END IF;
  RESET ROLE;
 END LOOP;
 RAISE NOTICE 'PASS: SQL163 grants, immutable version isolation, normal owned result, admin-only link and foreign-record denial';
END $$;
-- SQL164: same synthetic fixture, no production identities, all writes roll back.
DO $$
DECLARE fn text; actor uuid; denied boolean; managed jsonb; link jsonb; report jsonb; action jsonb;
 admin_id uuid:='10000000-0000-4000-8000-000000000005';
 owner_id uuid:='10000000-0000-4000-8000-000000000003';
 customer_id uuid:='10000000-0000-4000-8000-000000000001';
 counselor_id uuid:='20000000-0000-4000-8000-000000000001';
BEGIN
 IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';END IF;
 FOREACH fn IN ARRAY ARRAY['public.catalog_link_report(uuid,integer,text,text,uuid)','public.catalog_link_my_reports(uuid,uuid,integer)',
  'public.catalog_link_reports(text,uuid,text,integer)','public.catalog_link_report_get(uuid,integer)',
  'public.catalog_link_moderate(uuid,integer,integer,integer,text,text,boolean,uuid)','public.catalog_hidden_links(uuid,text,integer)','public.catalog_link_restore(uuid,integer,integer,text,boolean,uuid)'] LOOP
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN RAISE EXCEPTION 'Incorrect link execution grant: %',fn;END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY['private.catalog_link_projection(uuid,boolean)','private.sync_catalog_blog_links(uuid,jsonb)','private.catalog_link_report_json(uuid,boolean,integer)','private.catalog_hidden_link_json(uuid)'] LOOP
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Private link helper widened: %',fn;END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY['private.catalog_blog_links','private.catalog_link_url_states','private.catalog_link_reports','private.catalog_link_moderation_audit','private.catalog_link_requests','private.catalog_link_visibility_audit'] LOOP
  IF has_table_privilege('anon',fn,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',fn,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role',fn,'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'Direct link data access widened: %',fn;END IF;
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);SET LOCAL ROLE authenticated;
 managed:=public.get_catalog_management(counselor_id)->'selected';link:=managed->'blogLinks'->0;
 IF link IS NULL THEN
  managed:=public.save_catalog_profile(jsonb_build_object('counselorId',counselor_id,'revision',(managed->>'revision')::integer,
   'region',managed->>'region','fields',managed->'fields','methods',managed->'methods','concernTags',managed->'concernTags','styleTags',managed->'styleTags',
   'introduction',managed->>'introduction','photoUrl',COALESCE(managed->>'photoUrl',''),'cases',managed->'cases',
   'blogLinks',jsonb_build_array(jsonb_build_object('label','합성 권한 링크','url','https://example.invalid/permission-fixture'))))->'selected';
  link:=managed->'blogLinks'->0;
 END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',customer_id::text,true);SET LOCAL ROLE authenticated;
 report:=public.catalog_link_report((link->>'id')::uuid,(link->>'revision')::integer,'other','합성 권한 신고 검사',gen_random_uuid());
 IF public.catalog_link_my_reports(counselor_id,NULL,1)->>'total'='0' THEN RAISE EXCEPTION 'Own link report absent';END IF;
 RESET ROLE;
 FOREACH actor IN ARRAY ARRAY[customer_id,'10000000-0000-4000-8000-000000000002'::uuid,owner_id,'10000000-0000-4000-8000-000000000004'::uuid,'10000000-0000-4000-8000-000000000006'::uuid] LOOP
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);SET LOCAL ROLE authenticated;
  denied:=false;
  BEGIN PERFORM public.catalog_link_moderate((report->>'reportId')::uuid,1,(link->>'revision')::integer,(link->>'moderationRevision')::integer,'hide','합성 권한 처리 검사',true,gen_random_uuid());
  EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='LINK_FORBIDDEN';END;
  IF NOT denied THEN RAISE EXCEPTION 'Non-admin link action allowed';END IF;
  denied:=false;BEGIN PERFORM public.catalog_link_restore((link->>'id')::uuid,(link->>'revision')::integer,(link->>'moderationRevision')::integer,'합성 권한 복구 검사',true,gen_random_uuid());EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='LINK_FORBIDDEN';END;
  IF NOT denied THEN RAISE EXCEPTION 'Non-admin link restore allowed';END IF;
  IF actor='10000000-0000-4000-8000-000000000006'::uuid THEN
   IF (public.catalog_link_reports()->>'canModerate')::boolean THEN RAISE EXCEPTION 'Ops can moderate links';END IF;
  ELSE
   denied:=false;BEGIN PERFORM public.catalog_link_reports();EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='LINK_FORBIDDEN';END;
   IF NOT denied THEN RAISE EXCEPTION 'Non-ops link queue exposed';END IF;
  END IF;
  RESET ROLE;
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);SET LOCAL ROLE authenticated;
 action:=public.catalog_link_moderate((report->>'reportId')::uuid,(report->>'reportRevision')::integer,(link->>'revision')::integer,(link->>'moderationRevision')::integer,'hide','합성 권한 처리 검사',true,gen_random_uuid());
 IF (public.get_catalog_counselor(counselor_id)->'blogLinks') @> jsonb_build_array(jsonb_build_object('id',link->>'id')) THEN RAISE EXCEPTION 'Hidden link leaked publicly';END IF;
 RESET ROLE;
 RAISE NOTICE 'PASS: SQL164 grants, own receipt, ops read-only, admin action and public omission';
END $$;
-- SQL165: authenticated personal catalog; reads only under each fixture actor.
DO $$
DECLARE actor uuid; result jsonb; denied boolean;
BEGIN
 IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';END IF;
 IF has_function_privilege('anon','public.list_my_catalog_counselors(jsonb)','EXECUTE') OR has_function_privilege('service_role','public.list_my_catalog_counselors(jsonb)','EXECUTE')
  OR NOT has_function_privilege('authenticated','public.list_my_catalog_counselors(jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Incorrect personal catalog execution grant';END IF;
 FOREACH actor IN ARRAY ARRAY['10000000-0000-4000-8000-000000000001'::uuid,'10000000-0000-4000-8000-000000000002'::uuid,'10000000-0000-4000-8000-000000000003'::uuid,
  '10000000-0000-4000-8000-000000000004'::uuid,'10000000-0000-4000-8000-000000000005'::uuid,'10000000-0000-4000-8000-000000000006'::uuid] LOOP
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);SET LOCAL ROLE authenticated;
  result:=public.list_my_catalog_counselors('{}');
  IF result->>'actorId' IS DISTINCT FROM actor::text THEN RAISE EXCEPTION 'Personal catalog actor mismatch';END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(result->'items') item WHERE NOT EXISTS(
   SELECT 1 FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id WHERE t.id=(item->>'id')::uuid
    AND t.is_active AND b.user_id=actor AND b.status='completed' AND b.payment_environment='live' AND b.user_id IS DISTINCT FROM t.user_id
    AND ((b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')<=statement_timestamp())) THEN RAISE EXCEPTION 'Personal catalog returned unowned or ineligible counselor';END IF;
  denied:=false;BEGIN PERFORM public.list_my_catalog_counselors(jsonb_build_object('userId',actor));EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='Invalid catalog query';END;
  IF NOT denied THEN RAISE EXCEPTION 'Personal catalog accepted owner override';END IF;
  RESET ROLE;
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub','',true);SET LOCAL ROLE authenticated;
 denied:=false;BEGIN PERFORM public.list_my_catalog_counselors('{}');EXCEPTION WHEN raise_exception THEN denied:=SQLERRM='CATALOG_AUTH_REQUIRED';END;
 IF NOT denied THEN RAISE EXCEPTION 'Personal catalog accepted empty actor';END IF;
 RESET ROLE;
 RAISE NOTICE 'PASS: SQL165 caller scope, private grant and owner override denial';
END $$;
-- SQL166 keeps the private validation helper inaccessible and the save RPC
-- authenticated-only. A draft answer is visible only to its owner until submit.
DO $$
DECLARE applicant uuid := '10000000-0000-4000-8000-000000000001'; actor uuid;
        saved jsonb; result jsonb; denied boolean;
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
  END IF;
  IF has_function_privilege('anon','public.onboarding_save_draft(jsonb,integer,uuid)','EXECUTE') OR
     has_function_privilege('service_role','public.onboarding_save_draft(jsonb,integer,uuid)','EXECUTE') OR
     NOT has_function_privilege('authenticated','public.onboarding_save_draft(jsonb,integer,uuid)','EXECUTE') OR
     has_function_privilege('authenticated','private.onboarding_validate(jsonb,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected office validation or draft save grant';
  END IF;
  PERFORM set_config('request.jwt.claim.sub',applicant::text,true); SET LOCAL ROLE authenticated;
  saved := public.onboarding_save_draft('{"field":"tarot","method":"booking","hasConsultationOffice":false}',0,gen_random_uuid());
  result := public.onboarding_get_application((saved->>'id')::uuid);
  IF (result#>'{application,draft,hasConsultationOffice}') IS DISTINCT FROM 'false'::jsonb OR
     (saved->'hasConsultationOffice') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'Explicit no office answer did not survive owner save/read';
  END IF;
  IF (result#>'{application,draft}') ?| ARRAY['address','addressDetail'] THEN
    RAISE EXCEPTION 'Legacy draft unexpectedly gained address fields';
  END IF;
  saved := public.onboarding_save_draft(
    '{"field":"tarot","method":"booking","address":"synthetic-private-marker","addressDetail":null}',
    (saved->>'revision')::integer,gen_random_uuid());
  result := public.onboarding_get_application((saved->>'id')::uuid);
  IF result#>>'{application,draft,address}' IS DISTINCT FROM 'synthetic-private-marker'
     OR result#>'{application,draft,addressDetail}' IS DISTINCT FROM 'null'::jsonb
     OR result#>'{application,draft,hasConsultationOffice}' IS DISTINCT FROM 'false'::jsonb
     OR result#>'{application,submittedSnapshot}' IS DISTINCT FROM 'null'::jsonb
     OR saved ?| ARRAY['address','addressDetail'] THEN
    RAISE EXCEPTION 'Private draft answers, missing submission or redacted receipt differ';
  END IF;
  RESET ROLE;
  FOREACH actor IN ARRAY ARRAY['10000000-0000-4000-8000-000000000002'::uuid,'10000000-0000-4000-8000-000000000003'::uuid,
    '10000000-0000-4000-8000-000000000004'::uuid,'10000000-0000-4000-8000-000000000005'::uuid,'10000000-0000-4000-8000-000000000006'::uuid] LOOP
    PERFORM set_config('request.jwt.claim.sub',actor::text,true); SET LOCAL ROLE authenticated;
    denied := false;
    BEGIN PERFORM public.onboarding_get_application((saved->>'id')::uuid);
      EXCEPTION WHEN raise_exception THEN denied := SQLERRM='ONBOARDING_NOT_FOUND'; END;
    IF NOT denied THEN RAISE EXCEPTION 'Another actor read an unsubmitted office answer'; END IF;
    RESET ROLE;
  END LOOP;
END $$;
-- SQL168: the booking-only fixture predates subscriptions. When the scheduler
-- is installed, including every full database, only its owner may invoke it.
DO $$
DECLARE dispatch_fn regprocedure := to_regprocedure('private.dispatch_counselor_alerts()');
        db_role text;
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
  END IF;
  IF dispatch_fn IS NOT NULL THEN
    FOREACH db_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(db_role, dispatch_fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected private return dispatcher grant to %', db_role;
      END IF;
    END LOOP;
  END IF;
END $$;
-- SQL179: apply to databases with the onboarding consent migration.
DO $$
DECLARE fn regprocedure; role_name text;
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
  END IF;
  IF to_regclass('private.onboarding_consent_events') IS NOT NULL THEN
    FOREACH fn IN ARRAY ARRAY[
      'public.onboarding_my_consent(uuid,uuid)'::regprocedure,
      'public.onboarding_choose_consent(uuid,uuid,text,uuid,integer,text,uuid,uuid)'::regprocedure
    ] LOOP
      IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE')
        OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN
        RAISE EXCEPTION 'Incorrect applicant consent grant: %',fn;
      END IF;
    END LOOP;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(role_name,'private.onboarding_consent_rows(uuid)','EXECUTE')
        OR has_table_privilege(role_name,'private.onboarding_consent_events','SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'Unexpected direct consent access: %',role_name;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('anon','public.onboarding_public_consent_terms()','EXECUTE')
      OR NOT has_function_privilege('authenticated','public.onboarding_public_consent_terms()','EXECUTE')
      OR has_function_privilege('service_role','public.onboarding_public_consent_terms()','EXECUTE') THEN
      RAISE EXCEPTION 'Incorrect grant to the public terms projection';
    END IF;
  END IF;
END $$;
-- SQL180: December 1 public FAQ and authenticated trial features in equipped fixtures.
DO $$
DECLARE fn regprocedure; screening regprocedure:=to_regprocedure('public.support_counselor_screening(integer)');
  checks regprocedure[]:=ARRAY[]::regprocedure[];
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
  END IF;
  IF to_regclass('private.inquiry_phone_trials') IS NOT NULL THEN
    checks:=array_append(checks,'public.inquiry_phone_trial(uuid,uuid,text,uuid)'::regprocedure);
  END IF;
  IF to_regclass('private.trial_consult_pass_uses') IS NOT NULL THEN
    checks:=checks||ARRAY['public.trial_consult_pass_usage(uuid)'::regprocedure,
      'public.apply_trial_consult_pass(uuid,uuid,uuid)'::regprocedure];
  END IF;
  FOREACH fn IN ARRAY checks LOOP
    IF NOT has_function_privilege('authenticated',fn,'EXECUTE') OR has_function_privilege('anon',fn,'EXECUTE')
      OR has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Incorrect trial grant: %',fn; END IF;
  END LOOP;
  IF screening IS NOT NULL AND (NOT has_function_privilege('anon',screening,'EXECUTE')
    OR NOT has_function_privilege('authenticated',screening,'EXECUTE')
    OR has_function_privilege('service_role',screening,'EXECUTE')) THEN
    RAISE EXCEPTION 'Incorrect public screening FAQ grant';
  END IF;
END $$;
-- SQL181: public price/slots and guarded 15-minute trial appointments.
DO $$
DECLARE fn regprocedure; role_name text;
BEGIN
  IF current_setting('app.test_fixture',true) IS DISTINCT FROM 'daon-synthetic-v1' THEN
    RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required';
  END IF;
  IF to_regclass('private.chat_trial_calendar') IS NOT NULL THEN
    FOREACH fn IN ARRAY ARRAY['public.manage_chat_trial_offer(uuid,uuid,integer,boolean,integer)'::regprocedure,
      'public.book_chat_trial(uuid,uuid,uuid,date,time,integer,integer)'::regprocedure,
      'public.change_chat_trial(uuid,uuid,integer,date,time,boolean)'::regprocedure,
      'public.list_chat_trials(uuid,uuid)'::regprocedure] LOOP
      IF NOT has_function_privilege('authenticated',fn,'EXECUTE') OR has_function_privilege('anon',fn,'EXECUTE')
        OR has_function_privilege('service_role',fn,'EXECUTE') THEN
        RAISE EXCEPTION 'Incorrect trial appointment grant: %',fn;
      END IF;
    END LOOP;
    FOREACH fn IN ARRAY ARRAY['public.chat_trial_price(public.tarotists)'::regprocedure,
      'public.get_available_booking_slots(uuid,date,integer)'::regprocedure] LOOP
      IF NOT has_function_privilege('authenticated',fn,'EXECUTE') OR NOT has_function_privilege('anon',fn,'EXECUTE')
        OR has_function_privilege('service_role',fn,'EXECUTE') THEN
        RAISE EXCEPTION 'Incorrect public trial appointment grant: %',fn;
      END IF;
    END LOOP;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_table_privilege(role_name,'private.chat_trial_calendar','SELECT,INSERT,UPDATE,DELETE')
        OR has_table_privilege(role_name,'private.chat_trial_offers','SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'Unexpected access to private trial appointment tables: %',role_name;
      END IF;
      FOREACH fn IN ARRAY ARRAY['private.check_chat_trial_reschedule_proposal()'::regprocedure,
        'private.sync_regular_chat_calendar()'::regprocedure,'private.validate_chat_trial_slot(uuid,uuid,date,time)'::regprocedure] LOOP
        IF has_function_privilege(role_name,fn,'EXECUTE') THEN
          RAISE EXCEPTION 'Unexpected trial appointment helper grant: % %',role_name,fn;
        END IF;
      END LOOP;
    END LOOP;
  END IF;
END $$;
-- SQL182: real-time consultation suite.
-- Consultation permissions. Older reduced fixtures may contain none, or only
-- the first migration. Check every installed operation and its full signature.
DO $$
DECLARE fn text; signature regprocedure; who text;
BEGIN
 IF current_setting('app.test_fixture', true) IS DISTINCT FROM 'daon-synthetic-v1'
 THEN RAISE EXCEPTION 'BLOCKED: isolated synthetic marker required'; END IF;
 FOREACH fn IN ARRAY ARRAY[
   'public.teacher_discipline(uuid,uuid,text,text,integer,integer,uuid,uuid)',
   'public.customer_discipline(uuid,uuid,text,text,integer,integer,uuid)',
   'public.consult_directory(uuid,text,text,integer)',
   'public.consult_review_summary(uuid,uuid,uuid)',
   'public.consult_time_protection(uuid,text,uuid,text,text,text,integer,boolean,integer,boolean,uuid)',
   'public.review_cash_booking(uuid,uuid,text,integer,text,boolean)',
   'public.cash_review_queue(uuid)',
   'public.manage_voice_samples(uuid,uuid,integer,jsonb)',
   'public.voice_match(uuid,uuid,integer,boolean)',
   'public.consult_misses(uuid,text,uuid,text,integer,integer,uuid,text,boolean)',
   'public.instant_consult(uuid,text,uuid,uuid,uuid,integer)',
   'public.consult_room(uuid,uuid,text,text,uuid,bigint,bigint)',
   'public.consult_call(uuid,uuid,text,uuid,text,jsonb,integer)',
   'public.teacher_inbox_overview(uuid,uuid[])',
   'public.teacher_open_booking_inquiry(uuid,uuid)'
 ] LOOP
   signature:=to_regprocedure(fn);
   IF signature IS NOT NULL AND
     (has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('service_role',signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',signature,'EXECUTE'))
   THEN RAISE EXCEPTION 'Incorrect consultation grant: %',fn; END IF;
 END LOOP;
 FOREACH fn IN ARRAY ARRAY[
   'private.instant_consult_base(uuid,text,uuid,uuid,uuid,integer)',
   'private.instant_consult_staff(uuid,text,uuid,uuid,uuid,integer)',
   'private.teacher_active_until(uuid,uuid,timestamp with time zone)',
   'private.capture_consult_join()','private.approve_time_refund(uuid,integer)',
   'private.cash_client_guard()','private.cash_final_guard()',
   'private.guard_consult_miss()',
   'private.consult_sweep(uuid)','private.instant_free(uuid,timestamp with time zone)',
   'private.consult_notify(uuid,text,text,text,text)','private.consult_ended(uuid,uuid,uuid)'
 ] LOOP
   signature:=to_regprocedure(fn);
   FOREACH who IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
     IF signature IS NOT NULL AND has_function_privilege(who,signature,'EXECUTE')
     THEN RAISE EXCEPTION 'Incorrect consultation grant: % to %',fn,who; END IF;
   END LOOP;
 END LOOP;
 signature:=to_regprocedure('public.list_voice_samples(uuid[])');
 IF signature IS NOT NULL AND (NOT has_function_privilege('anon',signature,'EXECUTE')
    OR NOT has_function_privilege('authenticated',signature,'EXECUTE')
    OR has_function_privilege('service_role',signature,'EXECUTE'))
 THEN RAISE EXCEPTION 'Incorrect public voice sample grant'; END IF;
 FOREACH fn IN ARRAY ARRAY['private.consult_time_cases','private.consult_time_status',
                           'private.cash_evidence','private.cash_claims','private.cash_flags',
                           'private.voice_samples','private.voice_matches'] LOOP
   FOREACH who IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
     IF to_regclass(fn) IS NOT NULL AND has_table_privilege(who,to_regclass(fn),'SELECT,INSERT,UPDATE,DELETE')
     THEN RAISE EXCEPTION 'Unexpected private table grant: % to %',fn,who; END IF;
   END LOOP;
 END LOOP;
END $$;
ROLLBACK;
