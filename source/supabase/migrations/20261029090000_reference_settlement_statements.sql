-- Test-only statements. No account settings, payout ledger, transfer, or paid state.
BEGIN;
CREATE TABLE private.statement_settings(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),enabled boolean NOT NULL DEFAULT false);
INSERT INTO private.statement_settings(singleton) VALUES(true);
CREATE TABLE private.statement_test_users(user_id uuid PRIMARY KEY REFERENCES auth.users(id));
CREATE TABLE private.statement_policies(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),version bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 80),commission_bps integer NOT NULL CHECK(commission_bps BETWEEN 0 AND 10000),
 reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 5 AND 500),created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.settlement_statements(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),counselor_id uuid NOT NULL REFERENCES public.tarotists(id),period date NOT NULL CHECK(extract(day FROM period)=1),
 policy_id uuid NOT NULL REFERENCES private.statement_policies(id),source_hash text NOT NULL,rows jsonb NOT NULL,totals jsonb NOT NULL,
 review_state text NOT NULL DEFAULT 'unreviewed' CHECK(review_state IN('unreviewed','reviewed','needs_review')),
 revision integer NOT NULL DEFAULT 1,created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(counselor_id,period,policy_id,source_hash)
);
CREATE TABLE private.statement_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,statement_id uuid REFERENCES private.settlement_statements(id),
 policy_id uuid REFERENCES private.statement_policies(id),actor_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK(action IN('policy_created','calculated','reviewed','needs_review','exported')),
 reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.statement_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.statement_test_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.statement_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.statement_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.statement_settings,private.statement_test_users,private.statement_policies,private.settlement_statements,private.statement_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.statement_policies_version_seq,private.statement_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.statement_actor() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'STATEMENT_AUTH_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.statement_settings WHERE singleton AND enabled) OR NOT EXISTS(SELECT 1 FROM private.statement_test_users WHERE user_id=actor) THEN RAISE EXCEPTION 'STATEMENT_DISABLED';END IF;
 RETURN actor;
END $$;
CREATE FUNCTION private.statement_access(_counselor_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND (user_id=auth.uid() OR private.has_role(auth.uid(),'admin')))
$$;
CREATE FUNCTION private.statement_view(_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE s private.settlement_statements;p private.statement_policies;BEGIN
 PERFORM private.statement_actor();SELECT * INTO s FROM private.settlement_statements WHERE id=_id;
 IF s.id IS NULL OR NOT private.statement_access(s.counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.statement_policies WHERE id=s.policy_id;
 RETURN jsonb_build_object('id',s.id,'counselorId',s.counselor_id,'counselorName',(SELECT name FROM public.tarotists WHERE id=s.counselor_id),
  'period',to_char(s.period,'YYYY-MM'),'policy',jsonb_build_object('id',p.id,'version',p.version,'name',p.name,'commissionBps',p.commission_bps),
  'sourceHash',s.source_hash,'rows',s.rows,'totals',s.totals,'state',s.review_state,'revision',s.revision,'createdAt',s.created_at,
  'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'action',a.action,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id) FROM private.statement_audit a WHERE a.statement_id=s.id),'[]'));
END $$;

CREATE FUNCTION public.statement_dashboard(_period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();month date;BEGIN
 IF _period IS NULL OR _period !~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;month:=(_period||'-01')::date;
 IF NOT private.has_role(actor,'admin') AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 RETURN jsonb_build_object('actorId',actor,'admin',private.has_role(actor,'admin'),'period',_period,
 'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) ORDER BY t.name,t.id) FROM public.tarotists t WHERE private.statement_access(t.id)),'[]'),
 'policies',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'version',p.version,'commissionBps',p.commission_bps) ORDER BY p.version DESC) FROM private.statement_policies p),'[]'),
 'statements',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'counselorId',s.counselor_id,'counselorName',t.name,'state',s.review_state,'createdAt',s.created_at,'policyVersion',p.version,'totals',s.totals) ORDER BY s.created_at DESC,s.id) FROM private.settlement_statements s JOIN public.tarotists t ON t.id=s.counselor_id JOIN private.statement_policies p ON p.id=s.policy_id WHERE s.period=month AND private.statement_access(s.counselor_id)),'[]'));
END $$;
CREATE FUNCTION public.statement_policy_create(_name text,_commission_bps integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();payload jsonb:=jsonb_build_array(_name,_commission_bps,_reason);cached jsonb;p private.statement_policies;BEGIN
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF _name IS NULL OR char_length(btrim(_name)) NOT BETWEEN 1 AND 80 OR _commission_bps IS NULL OR _commission_bps NOT BETWEEN 0 AND 10000 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _request_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_policy',payload);IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'policyId',cached->>'id','replayed',true);END IF;
 INSERT INTO private.statement_policies(name,commission_bps,reason,created_by) VALUES(btrim(_name),_commission_bps,btrim(_reason),actor) RETURNING * INTO p;
 INSERT INTO private.statement_audit(policy_id,actor_id,action,reason) VALUES(p.id,actor,'policy_created',btrim(_reason));
 PERFORM private.support_finish_request(_request_id,'statement_policy',payload,jsonb_build_object('id',p.id));
 RETURN jsonb_build_object('actorId',actor,'policyId',p.id,'replayed',false);
END $$;
CREATE FUNCTION public.statement_calculate(_counselor_id uuid,_period text,_policy_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();month date;p private.statement_policies;s private.settlement_statements;payload jsonb:=jsonb_build_array(_counselor_id,_period,_policy_id);cached jsonb;row_data jsonb;totals jsonb;fingerprint text;reused boolean:=false;BEGIN
 IF _period IS NULL OR _period !~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$' OR _request_id IS NULL OR _counselor_id IS NULL OR _policy_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 month:=(_period||'-01')::date;PERFORM 1 FROM public.tarotists WHERE id=_counselor_id FOR SHARE;
 IF NOT private.statement_access(_counselor_id) THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.statement_policies WHERE id=_policy_id;IF p.id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_calculate',payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view((cached->>'id')::uuid),'reused',true,'replayed',true);END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('statement:'||_counselor_id::text||':'||_period,0));
 WITH source AS(
  SELECT b.id,b.user_id,b.booking_date,b.booking_time,b.status::text status,b.price,b.payment_status::text payment_status,b.payment_environment,b.confirmation_basis,b.paid_at,b.updated_at,
   COALESCE(b.refund_amount,CASE WHEN b.payment_status='refunded' THEN b.price ELSE 0 END) refunded,
   COALESCE(NULLIF(left(pr.nickname,80),''),NULLIF(left(pr.display_name,80),''),'고객') label
  FROM public.bookings b LEFT JOIN public.profiles pr ON pr.user_id=b.user_id WHERE b.tarotist_id=_counselor_id AND b.booking_date>=month AND b.booking_date<month+interval '1 month'
 ), amounts AS(
  SELECT src.*,CASE WHEN confirmation_basis='self_report' AND paid_at IS NOT NULL THEN greatest(0,price-refunded) ELSE 0 END reported,
   CASE WHEN payment_environment='live' AND confirmation_basis='provider_verified' AND paid_at IS NOT NULL AND payment_status IN('paid','refunded') THEN greatest(0,price-refunded) ELSE 0 END verified,
   CASE WHEN payment_environment<>'live' AND confirmation_basis IN('provider_verified','simulator_verified') AND paid_at IS NOT NULL AND payment_status IN('paid','refunded') THEN greatest(0,price-refunded) ELSE 0 END test_verified
  FROM source src
 ), calculated AS(
  SELECT a.*,CASE WHEN status='completed' THEN floor(verified::numeric*(10000-p.commission_bps)/10000)::bigint ELSE 0 END planned FROM amounts a
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('bookingId',id,'customerId',user_id,'customerLabel',label,'date',booking_date,'time',booking_time,'status',status,
  'bookingAmount',price,'reportedAmount',reported,'verifiedReceiptAmount',verified,'testReceiptAmount',test_verified,'refundAmount',refunded,'plannedAmount',planned,
  'paymentStatus',payment_status,'environment',payment_environment,'confirmationBasis',confirmation_basis,'updatedAt',updated_at) ORDER BY booking_date,booking_time,id),'[]'),
 jsonb_build_object('bookings',count(*),'bookingAmount',COALESCE(sum(price),0),'reportedAmount',COALESCE(sum(reported),0),'verifiedReceiptAmount',COALESCE(sum(verified),0),'testReceiptAmount',COALESCE(sum(test_verified),0),'refundAmount',COALESCE(sum(refunded),0),'plannedAmount',COALESCE(sum(planned),0))
 INTO row_data,totals FROM calculated;
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(_counselor_id,month,p.id,p.commission_bps,row_data,totals)::text,'UTF8')),'hex');
 SELECT * INTO s FROM private.settlement_statements WHERE counselor_id=_counselor_id AND period=month AND policy_id=p.id AND source_hash=fingerprint;
 IF s.id IS NULL THEN
  INSERT INTO private.settlement_statements(counselor_id,period,policy_id,source_hash,rows,totals,created_by) VALUES(_counselor_id,month,p.id,fingerprint,row_data,totals,actor) RETURNING * INTO s;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,p.id,actor,'calculated','시험 규칙으로 계산. 송금 처리 없음.');
 ELSE reused:=true;END IF;
 PERFORM private.support_finish_request(_request_id,'statement_calculate',payload,jsonb_build_object('id',s.id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(s.id),'reused',reused,'replayed',false);
END $$;
CREATE FUNCTION public.statement_get(_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();BEGIN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id));END $$;
CREATE FUNCTION public.statement_review(_id uuid,_state text,_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();s private.settlement_statements;payload jsonb:=jsonb_build_array(_id,_state,_revision,_reason);cached jsonb;BEGIN
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF _state IS NULL OR _state NOT IN('reviewed','needs_review') OR _revision IS NULL OR _revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _request_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'statement_review',payload);IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',true);END IF;
 SELECT * INTO s FROM private.settlement_statements WHERE id=_id FOR UPDATE;IF s.id IS NULL THEN RAISE EXCEPTION 'STATEMENT_FORBIDDEN';END IF;
 IF s.revision<>_revision THEN RAISE EXCEPTION 'STATEMENT_CONFLICT';END IF;
 IF s.review_state<>_state THEN UPDATE private.settlement_statements SET review_state=_state,revision=revision+1 WHERE id=_id;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,s.policy_id,actor,_state,btrim(_reason));END IF;
 PERFORM private.support_finish_request(_request_id,'statement_review',payload,jsonb_build_object('id',_id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id),'replayed',false);
END $$;
CREATE FUNCTION public.statement_export(_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=private.statement_actor();data jsonb;payload jsonb:=jsonb_build_array(_id);cached jsonb;BEGIN
 IF _request_id IS NULL THEN RAISE EXCEPTION 'STATEMENT_INVALID';END IF;
 data:=private.statement_view(_id);cached:=private.support_cached_request(_request_id,'statement_export',payload);
 IF cached IS NULL THEN
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(_id,(data->'policy'->>'id')::uuid,actor,'exported','시험 명세 CSV 내보내기');
  PERFORM private.support_finish_request(_request_id,'statement_export',payload,jsonb_build_object('id',_id));
 END IF;
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(_id));
END $$;
REVOKE ALL ON FUNCTION private.statement_actor(),private.statement_access(uuid),private.statement_view(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.statement_dashboard(text),public.statement_policy_create(text,integer,text,uuid),public.statement_calculate(uuid,text,uuid,uuid),public.statement_get(uuid),public.statement_review(uuid,text,integer,text,uuid),public.statement_export(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.statement_dashboard(text),public.statement_policy_create(text,integer,text,uuid),public.statement_calculate(uuid,text,uuid,uuid),public.statement_get(uuid),public.statement_review(uuid,text,integer,text,uuid),public.statement_export(uuid,uuid) TO authenticated;
COMMIT;
