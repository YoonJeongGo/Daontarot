-- 146. Dedicated isolated inventory participants, independent of benefits eligibility.
-- Empty by default. Existing coupon/point participants and ledgers are unchanged.
BEGIN;
CREATE TABLE private.trial_flash_participants(user_id uuid PRIMARY KEY REFERENCES auth.users(id));
ALTER TABLE private.trial_flash_participants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trial_flash_participants FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.trial_flash_actor() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=auth.uid();BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'FLASH_AUTH_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.trial_flash_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.trial_flash_participants WHERE user_id=a) THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 RETURN a;END $$;

CREATE OR REPLACE FUNCTION private.process_trial_flash_sales() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE runid uuid;s record;e private.trial_flash_reopen_events;sub record;nid uuid;processed_count integer:=0;delivered_count integer:=0;BEGIN
 INSERT INTO private.trial_flash_runs(execution_role) VALUES(session_user) RETURNING id INTO runid;
 IF EXISTS(SELECT 1 FROM private.trial_flash_settings WHERE singleton AND allow_test) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
  FOR s IN SELECT id FROM private.trial_flash_sales WHERE published OR id IN(SELECT sale_id FROM private.trial_flash_claims WHERE status='held') ORDER BY id LOOP PERFORM private.trial_flash_sync(s.id);END LOOP;
  FOR e IN SELECT * FROM private.trial_flash_reopen_events WHERE processed_at IS NULL ORDER BY created_at,id FOR UPDATE LOOP
   PERFORM 1 FROM public.tarotists t JOIN private.trial_flash_sales f ON f.counselor_id=t.id WHERE f.id=e.sale_id FOR SHARE OF t;
   IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales f WHERE f.id=e.sale_id AND private.trial_flash_phase(f)='available') THEN
    UPDATE private.trial_flash_reopen_events SET processed_at=now(),suppressed=true WHERE id=e.id;
    INSERT INTO private.trial_flash_audit(sale_id,action,revision) SELECT e.sale_id,'suppress',revision FROM private.trial_flash_sales WHERE id=e.sale_id;CONTINUE;END IF;
   FOR sub IN SELECT cs.owner_id FROM private.counselor_subscriptions cs JOIN private.trial_flash_sales f ON f.counselor_id=cs.counselor_id
    JOIN private.trial_flash_participants p ON p.user_id=cs.owner_id WHERE f.id=e.sale_id AND cs.kind='flash_trial' AND cs.active AND cs.active_since<=e.created_at FOR UPDATE OF cs LOOP
    -- A consent row can wait on another transaction; recheck the live sale after that wait.
    IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales f WHERE f.id=e.sale_id AND private.trial_flash_phase(f)='available') THEN EXIT;END IF;
    nid:=NULL;
    INSERT INTO public.notifications(user_id,title,body,type,event_key,destination) VALUES(sub.owner_id,'시험 특가를 다시 신청할 수 있어요','수량이 다시 열렸어요. 실제 결제 없이 시험 신청만 할 수 있어요.','counselor_alert','flash-inventory:'||e.id::text,'/trial-deals/'||e.sale_id::text)
    ON CONFLICT(user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING RETURNING id INTO nid;
    IF nid IS NOT NULL THEN INSERT INTO private.trial_flash_deliveries VALUES(e.id,sub.owner_id,nid,now());delivered_count:=delivered_count+1;END IF;
   END LOOP;
   UPDATE private.trial_flash_reopen_events SET processed_at=now() WHERE id=e.id;processed_count:=processed_count+1;
   INSERT INTO private.trial_flash_audit(sale_id,action,revision) SELECT e.sale_id,'dispatch',revision FROM private.trial_flash_sales WHERE id=e.sale_id;
  END LOOP;
 END IF;
 UPDATE private.trial_flash_runs SET finished_at=clock_timestamp(),processed=processed_count,delivered=delivered_count WHERE id=runid;
 RETURN jsonb_build_object('id',runid,'processed',processed_count,'delivered',delivered_count);END $$;
COMMIT;
