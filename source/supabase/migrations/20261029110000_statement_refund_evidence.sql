-- Statement-only accounting correction. Never mutate bookings, payment evidence,
-- previous snapshots or function grants. A cancellation refund amount can be a
-- policy estimate; only the recorded refunded status AND timestamp completes it.
BEGIN;
CREATE OR REPLACE FUNCTION public.statement_calculate(_counselor_id uuid,_period text,_policy_id uuid,_request_id uuid) RETURNS jsonb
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
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(_counselor_id,month,p.id,p.commission_bps,row_data,totals)::text,'UTF8')),'hex');
 SELECT * INTO s FROM private.settlement_statements WHERE counselor_id=_counselor_id AND period=month AND policy_id=p.id AND source_hash=fingerprint;
 IF s.id IS NULL THEN
  INSERT INTO private.settlement_statements(counselor_id,period,policy_id,source_hash,rows,totals,created_by) VALUES(_counselor_id,month,p.id,fingerprint,row_data,totals,actor) RETURNING * INTO s;
  INSERT INTO private.statement_audit(statement_id,policy_id,actor_id,action,reason) VALUES(s.id,p.id,actor,'calculated','환불 기록과 처리 완료를 구분한 시험 계산. 송금 처리 없음.');
 ELSE reused:=true;END IF;
 PERFORM private.support_finish_request(_request_id,'statement_calculate',payload,jsonb_build_object('id',s.id));
 RETURN jsonb_build_object('actorId',actor,'statement',private.statement_view(s.id),'reused',reused,'replayed',false);
END $$;
COMMIT;
