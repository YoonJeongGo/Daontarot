-- Regression assertions run in the privileged migration transaction, without modifying user data.
DO $$
DECLARE fn text; caller uuid := gen_random_uuid(); admin_id uuid; booking_id uuid; denied boolean; n bigint;
BEGIN
FOREACH fn IN ARRAY ARRAY['public.get_booking_ops_stats(date,date,text[])','public.list_booking_ops_rows(date,date,text[],integer)','public.list_unpaid_aging(integer)','public.my_permissions()','public.report_booking_deposit(uuid,text,text)','public.set_booking_cancel_reason(uuid,text)','public.set_booking_payment_status(uuid,text,integer,text)'] LOOP
 IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('service_role',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE') THEN RAISE EXCEPTION 'Invalid grants: %',fn; END IF;
END LOOP;
SELECT user_id INTO admin_id FROM public.user_roles WHERE role='admin' LIMIT 1;
SELECT id INTO booking_id FROM public.bookings WHERE user_id <> caller LIMIT 1;
IF admin_id IS NULL OR booking_id IS NULL THEN RAISE EXCEPTION 'Existing admin and booking needed for regression assertions'; END IF;
PERFORM set_config('request.jwt.claim.sub',caller::text,true);
PERFORM set_config('request.jwt.claims',json_build_object('sub',caller,'role','authenticated')::text,true);
SELECT total_bookings INTO n FROM public.get_booking_ops_stats('1900-01-01','9999-12-31',NULL);
IF n <> 0 THEN RAISE EXCEPTION 'Ordinary caller received operating statistics'; END IF;
IF EXISTS(SELECT 1 FROM public.list_booking_ops_rows('1900-01-01','9999-12-31',NULL,1000)) THEN RAISE EXCEPTION 'Ordinary caller received bookings'; END IF;
IF EXISTS(SELECT 1 FROM public.list_unpaid_aging(365)) THEN RAISE EXCEPTION 'Ordinary caller received aging data'; END IF;
IF EXISTS(SELECT 1 FROM public.my_permissions()) THEN RAISE EXCEPTION 'Ordinary caller received role permissions'; END IF;
denied := false;
BEGIN PERFORM public.set_booking_cancel_reason(gen_random_uuid(),'test'); EXCEPTION WHEN raise_exception THEN denied := SQLERRM='관리자만 취소 사유를 입력할 수 있습니다'; END;
IF NOT denied THEN RAISE EXCEPTION 'Non-admin cancel reason not blocked'; END IF;
denied := false;
BEGIN PERFORM public.set_booking_payment_status(gen_random_uuid(),'paid',NULL,NULL); EXCEPTION WHEN raise_exception THEN denied := SQLERRM='관리자만 결제 상태를 변경할 수 있습니다'; END;
IF NOT denied THEN RAISE EXCEPTION 'Non-admin payment change not blocked'; END IF;
denied := false;
BEGIN PERFORM public.report_booking_deposit(booking_id,'test',NULL); EXCEPTION WHEN raise_exception THEN denied := SQLERRM='본인 예약만 입금 보고할 수 있습니다'; END;
IF NOT denied THEN RAISE EXCEPTION 'Other-user deposit report not blocked'; END IF;
PERFORM set_config('request.jwt.claim.sub','',true);
PERFORM set_config('request.jwt.claims','{}',true);
denied := false;
BEGIN PERFORM public.report_booking_deposit(booking_id,'test',NULL); EXCEPTION WHEN raise_exception THEN denied := SQLERRM='본인 예약만 입금 보고할 수 있습니다'; END;
IF NOT denied THEN RAISE EXCEPTION 'Null identity report not blocked'; END IF;
PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
PERFORM set_config('request.jwt.claims',json_build_object('sub',admin_id,'role','authenticated')::text,true);
IF NOT EXISTS(SELECT 1 FROM public.my_permissions() WHERE permission='ops.view') THEN RAISE EXCEPTION 'Admin own permissions unavailable'; END IF;
PERFORM public.get_booking_ops_stats('1900-01-01','9999-12-31',NULL);
PERFORM public.list_booking_ops_rows('1900-01-01','9999-12-31',NULL,1000);
PERFORM public.list_unpaid_aging(365);
PERFORM public.set_booking_cancel_reason(gen_random_uuid(),'test');
PERFORM public.set_booking_payment_status(gen_random_uuid(),'paid',NULL,NULL);
PERFORM set_config('request.jwt.claim.sub','',true);
PERFORM set_config('request.jwt.claims','{}',true);
RAISE NOTICE 'PASS: seven RPC grants, ordinary/admin checks, other-owner and null-identity report rejection';
END $$;