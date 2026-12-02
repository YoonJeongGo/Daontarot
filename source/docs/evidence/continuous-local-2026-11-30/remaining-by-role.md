# 다온신타로에서 다음에 할 일

2026-11-30 UTC에 실행 소스 지문 `e73dd8e67244664bbcd04e60908160bf6819445fa6ab82e98c73d1b426a07306`과 예약 시간 경계값을 확인했다. 원본 216행·497요구·118그룹 중 다음 행동을 정하기 위한 9개 대표 항목이다. 원본 ID는 [원본 요구 원장](../../reference/REFERENCE_FEATURE_MATRIX.json)에 대응한다.

| 누가 / 원본 ID | 이미 되는 일 | 남은 행동과 확인할 결과 | 구분 | 시작 파일·함수 |
|---|---|---|---|---|
| 회원·상담사 / CM-0063-01·02, CM-0059-02 | 공개된 상담사의 30분 예약에서 허용 인원과 서버 확정액을 저장한다. | 상담사가 시험용 15분 채팅 상품과 가능한 시간을 지정하고 회원이 그 상품의 시간·인원·금액을 확인해 접수한다. 같은 시간 중복 접수와 일정 변경까지 검증한다. | 로컬 코드 가능. 운영 판매가·실제 채팅 제공은 별도 결정 | [ReserveContent](../../../src/routes/reserve.tsx), [createBookingAttempt](../../../src/lib/booking-create.ts), [enforce_booking_price](../../../supabase/migrations/20261130010000_counselor_booking_option.sql) |
| 회원·관리자 / CM-0025-01·CM-0026-01 | 합성 회원은 자기에게 배정된 시험 상담권을 한 번 교환하고 재로그인해 보유 상태를 본다. | 보유권을 대상 상담에 한 번 사용하고, 허용된 취소에서 한 번만 돌려받는다. 관리자 회수 시 원래 교환·사용·회수 이력을 대조한다. 현재 권리 행은 `exchanged_at`까지만 보유한다. | 로컬 코드 가능. 시험 사용·취소 규칙을 명시하고 운영 교환비·유효기간은 보류 | [MyPasses](../../../src/components/trial-consult-passes.tsx), [exchange_trial_consult_pass](../../../supabase/migrations/20261130090000_trial_consult_passes.sql) |
| 입점 신청자·관리자 / CM-0196 | 신청서 초안·제출과 관리자 심사·보완 메모가 있다. 제출 입력에는 단일 `confirmed`가 있다. | 신청자가 수신·녹취처럼 목적이 다른 항목을 각각 선택하고, 관리자와 신청자가 어느 문서 버전에 동의했는지 다시 확인한다. 실제 수신이나 녹음은 시작하지 않는다. | 로컬 코드 가능. 필수 여부·동의문·보존기간은 운영값·권리 | [ApplicationEditor](../../../src/components/counselor-onboarding.tsx), [onboardingSubmitSchema](../../../src/lib/onboarding.validation.ts), [submitOnboardingFn](../../../src/lib/onboarding.functions.ts) |
| 회원·담당 상담사·관리자 / CM-0059-01·02, CM-0197-02 | 임시 DB와 시험 신원에서 세 역할의 예약 조회와 관리자 심사 메모 이탈 보호를 검사했다. | 기존 격리 메인을 복구한 뒤 공식 Auth로 각자 로그인한다. 같은 예약의 시간·인원·금액, 신청 보완 메모의 대상과 타인 접근 거부를 실제 PostgREST·화면에서 재확인한다. | 공식 환경 재검사. 메인 DB 식별자·적용 이력과 합성 계정을 먼저 확인 | [submitBookingAttempt](../../../src/lib/booking-create.ts), [AdminApplicationActions](../../../src/components/counselor-onboarding.tsx), [예약 검사](booking-browser.json), [심사 검사](admin-review-browser.json) |
| 상담사 / CM-0203 | 계정 복구 요청·만료와 복구 링크 처리 코드가 있다. | 승인된 격리 수신함과 소유 합성 계정으로 요청부터 링크 소비·비밀번호 변경·재로그인까지 검사한다. 만료됐거나 이미 사용한 링크로 변경되지 않아야 한다. | 공식 환경 재검사. 실제 메일 발송·공유 계정 변경은 제외 | [RecoveryRequest](../../../src/components/recovery-request.tsx), [localRecoveryConfig·handleRecoveryRequest·handleRecoveryCallback](../../../src/server/recovery-request.server.ts) |
| 회원·상담사 / CM-0106-05 | 담당자가 입력한 별도 방문 안내를 게시하면 해당 상담사 소개에 문구가 보인다. 철회하면 사라진다. | 공개 승인을 받은 방문 장소에서 지도 또는 길찾기를 열 수 있어야 한다. 어떤 위치를 공개할지, 어느 지도 경로를 쓸지 정한 후 정확한 목적지와 철회를 확인한다. | 운영값·권리. 심사용 주소 자동 공개 금지 | [VenueForm](../../../src/components/counselor-venue-editor.tsx), [공개 소개 화면](../../../src/routes/counselors.$tarotistId.tsx), [게시·철회 검사](venue-browser.json) |
| 관리자·회원 / CM-0109-03 | 현재 게시된 정책을 읽는 함수가 있고, 취소·환불 검토 결과를 기록할 수 있다. | 운영자가 환불 가능 시점과 예외 기준을 승인한 뒤 FAQ 문구와 서버 결과를 대조한다. 기존 ‘24시간 전 전액 환불’ 안내의 승인 근거도 이때 확인한다. | 운영값·권리. 실제 환불 송금은 마지막 외부 단계 | [getCurrentPublicPolicyFn·publishSupportDocumentFn](../../../src/lib/support.functions.ts), [BookingPolicyActions](../../../src/components/booking-policy-actions.tsx), [override_cancel_booking](../../../supabase/migrations/20261026050000_booking_policy_requests.sql) |
| 회원 / CM-0167-01~CM-0176-01 | 다온의 마음 정리·생활 정리 두 분류와 본인 대화방·기록 조회·삭제 코드가 있다. | 승인된 분야별 콘텐츠로 질문을 보내 답변을 받고, 재로그인한 뒤 같은 방에서 이어간다. 원본에 나온 캐릭터의 이름과 콘텐츠를 사용할 권리는 별도 확인 대상이다. | 운영값·권리, 마지막 외부. 실제 AI 요청은 미실행 | [AI_PERSONAS](../../../src/lib/ai-conversations.ts), [AiBody](../../../src/components/ai-conversations.tsx), [runAiConversation](../../../src/server/ai-conversations.ts) |
| 회원·담당 상담사·관리자 / CM-0066-04·CM-0067-01 | 예약 접수·금액 검증과 결제사 시험용 발급·조회·입금 검증 코드가 있다. 부가서비스 견적 수락·요청 표시도 별도로 있다. | 소유한 TEST 상점의 주문에 시험 입금한 뒤 웹훅·공식 조회·해당 예약·세 화면의 결과를 대조한다. 최초 발급 응답이 유실되고 조회의 `secret=null`이면 자동 복구가 미해결이다. | 마지막 외부. 포인트·쿠폰 적용과 부가서비스 정산은 각각 별도 조건 | [sandboxCreateOrderFn](../../../src/lib/payment-sandbox.functions.ts), [issueSandboxOrder·receiveDepositCallback·reconcileSandboxOrder](../../../src/server/payment-sandbox-core.ts) |

## 첫 작업을 15분 예약으로 잡는 근거

[시간 경계 검사](booking-duration-boundary.json)와 같은 조건에서 두 제품 함수 `estimateBookingPrice`와 `generateSlots`를 다시 호출해 결과를 대조했다. 합성 단가 20,000원, 1명, 10~11시, 15분 간격에서 15분은 금액 계산 불가·슬롯 0개, 30분은 20,000원·3개, 45분은 금액 계산 불가·2개, 60분은 40,000원·1개였다. 45분 후보는 시간 계산 함수에서만 두 개가 나온다. 상품 선택·DB 예약 접수는 아래의 추가 검사가 필요하다.

[bookings_valid_duration](../../../supabase/migrations/20261025010000_booking_integrity.sql)은 30~240분의 30분 배수만 허용한다. [get_available_booking_slots](../../../supabase/migrations/20261026020000_availability_customer_blocks.sql)와 [request_booking_adjustment](../../../supabase/migrations/20261026050000_booking_policy_requests.sql)에도 시간 제약이 있다. [booking_offer·enforce_booking_price](../../../supabase/migrations/20261130010000_counselor_booking_option.sql)는 공개 옵션에 ID·인원을 담고 고객 신규 예약을 30분으로 검사한다. 새 상품을 고를 때 슬롯 계산·가격·접수·시간 겹침·일정 변경이 모두 같은 상품을 사용해야 한다. 운영 단가와 상품이 없는 상태에서는 격리 시험 설정만 사용한다.

## 다음 개발자가 로컬에서 시작하는 명령

프로젝트 내 설치된 도구로 현재 지문과 기존 예약 회귀부터 확인한다. 아래 명령은 이 문서의 재개 절차다. 제품 변경 후에는 합성 15분 상품의 정상 접수와 30분 기존 예약 보존을 확인하는 검사를 추가한다.

```powershell
Set-Location -LiteralPath 'D:\daon-handoff-source-2026-10-17\source'
node scripts/source-fingerprint.mjs
node node_modules/vitest/vitest.mjs run src/lib/booking-price.test.ts src/lib/booking-slots.test.ts src/lib/booking-create.test.ts src/test/db/booking-integrity.test.ts --maxWorkers=2
```

공식 격리 메인의 복구·확인 상태는 [로컬 실행 기록](runtime.json)과 [복구 사전 확인](recovery-preflight.json)에 있다. 위 회귀는 외부 호출 없이 실행하며 운영 DB, 실제 결제·PG TEST·웹훅, 외부 AI·메시지 발송, 배포와 공개 터널을 사용하지 않는다.
