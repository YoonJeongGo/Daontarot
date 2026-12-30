-- Include matched live transfers in trial statements. Never return transaction references.
-- The source hash includes the amounts, so only affected snapshots need recalculation.
BEGIN;
CREATE OR REPLACE FUNCTION private.statement_source(_counselor_id uuid,month date,_policy_id uuid) RETURNS jsonb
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
   CASE WHEN payment_environment='live' AND paid_at IS NOT NULL AND payment_status IN('paid','refunded')
      AND (confirmation_basis='provider_verified' OR (confirmation_basis='bank_verified' AND EXISTS(
       SELECT FROM private.cash_evidence e WHERE e.booking=src.id AND e.kind='receipt' AND e.amount=src.price
      ))) THEN greatest(price,0) ELSE 0 END verified,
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
REVOKE ALL ON FUNCTION private.statement_source(uuid,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
