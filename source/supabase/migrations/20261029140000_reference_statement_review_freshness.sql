-- Trial statement freshness and monthly snapshots only. No payment/payout writes.
BEGIN;
ALTER TABLE private.settlement_statements ADD COLUMN calculation_version integer NOT NULL DEFAULT 1;
ALTER TABLE private.settlement_statements ADD COLUMN policy_version bigint;
-- Existing snapshots are intentionally unchanged; unknown old calculation versions need recalculation.
CREATE FUNCTION private.statement_source_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM private.statement_settings WHERE singleton AND enabled) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('statement-source-v2',0));
 END IF;
 RETURN NULL;
END $$;
-- Statement-level locks precede row locks, including inserts/deletes/month moves and label/owner changes.
CREATE TRIGGER statement_source_bookings BEFORE INSERT OR UPDATE OR DELETE ON public.bookings FOR EACH STATEMENT EXECUTE FUNCTION private.statement_source_lock();
CREATE TRIGGER statement_source_profiles BEFORE INSERT OR UPDATE OR DELETE ON public.profiles FOR EACH STATEMENT EXECUTE FUNCTION private.statement_source_lock();
CREATE TRIGGER statement_source_counselors BEFORE INSERT OR UPDATE OR DELETE ON public.tarotists FOR EACH STATEMENT EXECUTE FUNCTION private.statement_source_lock();
CREATE FUNCTION private.statement_source(_counselor_id uuid,month date,_policy_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE p private.statement_policies;row_data jsonb;totals jsonb;fingerprint text;
BEGIN
 SELECT * INTO p FROM private.statement_policies WHERE id=_policy_id;
 IF p.id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 WITH source AS(
  SELECT b.id,b.user_id,b.booking_date,b.booking_time,b.status::text status,b.price,b.payment_status::text payment_status,b.payment_environment,b.confirmation_basis,b.paid_at,b.updated_at,b.refunded_at,
   COALESCE(b.refund_amount,0) refund_recorded,
   CASE WHEN b.payment_status='refunded' AND b.refunded_at IS NOT NULL THEN least(greatest(b.price,0),greatest(COALESCE(b.refund_amount,b.price),0)) ELSE 0 END refund_completed,
   COALESCE(NULLIF(left(pr.nickname,80),''),NULLIF(left(pr.display_name,80),''),'고객') label
  FROM public.bookings b LEFT JOIN public.profiles pr ON pr.user_id=b.user_id WHERE b.tarotist_id=_counselor_id AND b.booking_date>=month AND b.booking_date<month+interval '1 month'
 ), amounts AS(
  SELECT src.*,CASE WHEN confirmation_basis='self_report' AND paid_at IS NOT NULL THEN greatest(price,0) ELSE 0 END reported,
   CASE WHEN payment_environment='live' AND confirmation_basis='provider_verified' AND paid_at IS NOT NULL AND payment_status IN('paid','refunded') THEN greatest(price,0) ELSE 0 END verified,
   CASE WHEN payment_environment<>'live' AND confirmation_basis IN('provider_verified','simulator_verified') AND paid_at IS NOT NULL AND payment_status IN('paid','refunded') THEN greatest(price,0) ELSE 0 END test_verified,
   greatest(refund_recorded-refund_completed,0) refund_pending,
   (refund_recorded>refund_completed OR (payment_status='refunded' AND refunded_at IS NULL) OR refund_recorded<0) refund_review
  FROM source src
 ), calculated AS(
  SELECT a.*,CASE WHEN status='completed' AND NOT refund_review THEN floor(greatest(verified-refund_completed,0)::numeric*(10000-p.commission_bps)/10000)::bigint ELSE 0 END planned FROM amounts a
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('bookingId',id,'customerId',user_id,'customerLabel',label,'date',booking_date,'time',booking_time,'status',status,
  'bookingAmount',price,'reportedAmount',reported,'verifiedReceiptAmount',verified,'testReceiptAmount',test_verified,'refundAmount',refund_recorded,'completedRefundAmount',refund_completed,'pendingRefundAmount',refund_pending,'refundedAt',refunded_at,'refundReviewRequired',refund_review,'refundEvidenceVersion',1,'plannedAmount',planned,
  'paymentStatus',payment_status,'environment',payment_environment,'confirmationBasis',confirmation_basis,'updatedAt',updated_at) ORDER BY booking_date,booking_time,id),'[]'),
 jsonb_build_object('bookings',count(*),'bookingAmount',COALESCE(sum(price),0),'reportedAmount',COALESCE(sum(reported),0),'verifiedReceiptAmount',COALESCE(sum(verified),0),'testReceiptAmount',COALESCE(sum(test_verified),0),'refundAmount',COALESCE(sum(refund_recorded),0),'completedRefundAmount',COALESCE(sum(refund_completed),0),'pendingRefundAmount',COALESCE(sum(refund_pending),0),'refundReviewCount',count(*) FILTER(WHERE refund_review),'refundEvidenceVersion',1,'plannedAmount',COALESCE(sum(planned),0))
 INTO row_data,totals FROM calculated;
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(2,_counselor_id,month,p.id,p.version,p.commission_bps,row_data,totals)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('rows',row_data,'totals',totals,'sourceHash',fingerprint,'calculationVersion',2,'policyVersion',p.version);
END $$;
CREATE OR REPLACE FUNCTION private.statement_view(_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE s private.settlement_statements;p private.statement_policies;source jsonb;reasons jsonb:='[]';BEGIN
 PERFORM private.statement_actor();SELECT * INTO s FROM private.settlement_statements WHERE id=_id;
 IF s.id IS NULL OR NOT private.statement_access(s.counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.statement_policies WHERE id=s.policy_id;
 source:=private.statement_source(s.counselor_id,s.period,s.policy_id);
 IF s.calculation_version<>2 THEN reasons:=reasons||'"calculation_version"'::jsonb;END IF;
 IF s.policy_version IS DISTINCT FROM p.version THEN reasons:=reasons||'"policy_version"'::jsonb;END IF;
 IF s.source_hash<>source->>'sourceHash' THEN reasons:=reasons||'"source_changed"'::jsonb;END IF;
 RETURN jsonb_build_object('id',s.id,'counselorId',s.counselor_id,'counselorName',(SELECT name FROM public.tarotists WHERE id=s.counselor_id),
 'period',to_char(s.period,'YYYY-MM'),'policy',jsonb_build_object('id',p.id,'version',p.version,'name',p.name,'commissionBps',p.commission_bps),
 'sourceHash',s.source_hash,'rows',s.rows,'totals',s.totals,'state',s.review_state,'revision',s.revision,'createdAt',s.created_at,
 'calculationVersion',s.calculation_version,'policySnapshotVersion',s.policy_version,'freshness',jsonb_build_object('current',jsonb_array_length(reasons)=0,'reasons',reasons),
 'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'action',a.action,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id) FROM private.statement_audit a WHERE a.statement_id=s.id),'[]'));
END $$;
CREATE OR REPLACE FUNCTION public.statement_calculate(_counselor_id uuid,_period text,_policy_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid;month date;p private.statement_policies;s private.settlement_statements;payload jsonb:=jsonb_build_array(_counselor_id,_period,_policy_id);cached jsonb;source jsonb;reused boolean:=false;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('statement-source-v2',0));actor:=private.statement_actor();
 IF _period IS NULL OR _period !~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$' OR _request_id IS NULL OR _counselor_id IS NULL OR _policy_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 month:=(_period||'-01')::date;
 IF NOT private.statement_access(_counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.statement_policies WHERE id=_policy_id;IF p.id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_calculate',payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view((cached->>'id')::uuid),'reused',true,'replayed',true);END IF;
 source:=private.statement_source(_counselor_id,month,p.id);
 SELECT * INTO s FROM private.settlement_statements WHERE counselor_id=_counselor_id AND period=month AND policy_id=p.id AND source_hash=source->>'sourceHash';
 IF s.id IS NULL THEN
  INSERT INTO private.settlement_statements(counselor_id,period,policy_id,source_hash,rows,totals,created_by,calculation_version,policy_version,created_at)
  VALUES(_counselor_id,month,p.id,source->>'sourceHash',source->'rows',source->'totals',actor,2,p.version,clock_timestamp()) RETURNING * INTO s;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,p.id,actor,'calculated','현재 원자료와 시험 규칙으로 계산. 송금 처리 없음.');
 ELSE reused:=true;END IF;
 PERFORM private.support_finish_request(_request_id,'statement_calculate',payload,jsonb_build_object('id',s.id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(s.id),'reused',reused,'replayed',false);
END $$;
CREATE FUNCTION public.statement_review_current(_id uuid,_state text,_revision integer,_reason text,_request_id uuid,_source_hash text,_calculation_version integer,_policy_version bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid;s private.settlement_statements;payload jsonb:=jsonb_build_array(_id,_state,_revision,_reason,_source_hash,_calculation_version,_policy_version);cached jsonb;view jsonb;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('statement-source-v2',0));actor:=private.statement_actor();
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF _state IS NULL OR _state NOT IN('reviewed','needs_review') OR _revision IS NULL OR _revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _request_id IS NULL OR _source_hash IS NULL OR _calculation_version IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_review_current',payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',true);END IF;
 SELECT * INTO s FROM private.settlement_statements WHERE id=_id FOR UPDATE;
 IF s.id IS NULL OR NOT private.statement_access(s.counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF s.revision<>_revision OR s.source_hash<>_source_hash OR s.calculation_version<>_calculation_version OR s.policy_version IS DISTINCT FROM _policy_version THEN RAISE EXCEPTION 'STATEMENT_CONFLICT';END IF;
 view:=private.statement_view(_id);
 IF _state='reviewed' AND NOT (view->'freshness'->>'current')::boolean THEN RAISE EXCEPTION 'STATEMENT_STALE';END IF;
 IF s.review_state<>_state THEN
  UPDATE private.settlement_statements SET review_state=_state,revision=revision+1 WHERE id=_id;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,s.policy_id,actor,_state,btrim(_reason));
 END IF;
 PERFORM private.support_finish_request(_request_id,'statement_review_current',payload,jsonb_build_object('id',_id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',false);
END $$;
-- Legacy callers retain revision CAS but cannot bypass current-source/version checks.
CREATE OR REPLACE FUNCTION public.statement_review(_id uuid,_state text,_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid;s private.settlement_statements;payload jsonb:=jsonb_build_array(_id,_state,_revision,_reason);cached jsonb;view jsonb;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('statement-source-v2',0));actor:=private.statement_actor();
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF _state IS NULL OR _state NOT IN('reviewed','needs_review') OR _revision IS NULL OR _revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _request_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_review',payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',true);END IF;
 SELECT * INTO s FROM private.settlement_statements WHERE id=_id FOR UPDATE;
 IF s.id IS NULL OR NOT private.statement_access(s.counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF s.revision<>_revision THEN RAISE EXCEPTION 'STATEMENT_CONFLICT';END IF;
 view:=private.statement_view(_id);
 IF _state='reviewed' AND NOT (view->'freshness'->>'current')::boolean THEN RAISE EXCEPTION 'STATEMENT_STALE';END IF;
 IF s.review_state<>_state THEN
  UPDATE private.settlement_statements SET review_state=_state,revision=revision+1 WHERE id=_id;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,s.policy_id,actor,_state,btrim(_reason));
 END IF;
 PERFORM private.support_finish_request(_request_id,'statement_review',payload,jsonb_build_object('id',_id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',false);
END $$;
CREATE FUNCTION public.statement_monthly(_counselor_id uuid,_policy_id uuid,_from text,_to text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();start_month date;end_month date;month date;sid uuid;view jsonb;months jsonb:='[]';p private.statement_policies;BEGIN
 IF _from IS NULL OR _to IS NULL OR _from !~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$' OR _to !~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 start_month:=(_from||'-01')::date;end_month:=(_to||'-01')::date;
 IF start_month>end_month OR end_month>=start_month+interval '24 months' THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 IF NOT private.statement_access(_counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.statement_policies WHERE id=_policy_id;IF p.id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 FOR month IN SELECT generate_series(start_month,end_month,interval '1 month')::date LOOP
  SELECT id INTO sid FROM private.settlement_statements WHERE counselor_id=_counselor_id AND policy_id=_policy_id AND period=month ORDER BY created_at DESC,id DESC LIMIT 1;
  IF sid IS NULL THEN months:=months||jsonb_build_array(jsonb_build_object('period',to_char(month,'YYYY-MM'),'statement',NULL));
  ELSE
   view:=private.statement_view(sid);
   months:=months||jsonb_build_array(jsonb_build_object('period',to_char(month,'YYYY-MM'),'statement',view-'rows'-'history'));
  END IF;
 END LOOP;
 RETURN jsonb_build_object('actorId',actor,'counselorId',_counselor_id,'policyId',_policy_id,'from',_from,'to',_to,'months',months);
END $$;
REVOKE ALL ON FUNCTION private.statement_source_lock(),private.statement_source(uuid,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.statement_review_current(uuid,text,integer,text,uuid,text,integer,bigint),public.statement_monthly(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.statement_review_current(uuid,text,integer,text,uuid,text,integer,bigint),public.statement_monthly(uuid,uuid,text,text) TO authenticated;
COMMIT;
