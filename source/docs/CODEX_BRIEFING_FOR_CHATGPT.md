# 2026-11-30 다온신타로 로컬 구현과 검증

확인 2026-11-30T13:51:01.072Z UTC. 제품 루트 D:/daon-handoff-source-2026-10-17/source. 작업 시작 실행 지문 5485677739544ebb8914d67b939955b11bf71015cb27180f01c4cd6c73dfb94f → 현재 e73dd8e67244664bbcd04e60908160bf6819445fa6ab82e98c73d1b426a07306. 작업·제품 루트에서 Git 메타데이터를 찾지 못했다.

원본 216행 · 497요구 · 118그룹. 요구 구현 178 / 부분 294 / 미구현 25. 그룹 52 / 62 / 4. 이번 선택 원본 33개. 누적 원본 전체 수락 7개, 미실행 490개. 이번 전체 수락 추가 0개. 부분 구현과 미구현 319개가 남는다.

## 화면에서 달라진 일

선택한 원본 33개 중 31개는 이번 제품 변경과 연결된다. 인기 주제에서 검색으로 이동하는 CM-0037-02와 공개 선발 FAQ인 CM-0103-01은 기존 경로를 다시 검증했다. 미구현에서 부분 구현으로 바뀐 12개는 시험 상담권 2개, 상담노트 공개 표시·필터 3개, 공개 방문 안내 1개, 문의·견적·시험 청구 요청 6개다.

다음 개발 검토에는 [원본 메뉴별 미완료 요구 전체](evidence/continuous-local-2026-11-30/remaining-all.md)와 [현재 코드에서 직접 확인한 9개 대표 작업](evidence/continuous-local-2026-11-30/remaining-by-role.md)을 함께 사용한다.

SQL 호환 검사에는 테스트용 예약 DB 초기화와 알림 마이그레이션 일부도 사용했다. 일부 구문은 선행 파일 30개와 신규 파일 9개의 전체 적용 건수에서 제외했다. [SQL 실행 범위](evidence/continuous-local-2026-11-30/migration-chain.json)에 해당 파일·줄·SHA-256이 있다.

- 고객은 홈에서 관계 정리를 열고 세 번 선택한 결과를 자기 기록에서 다시 볼 수 있다. 예약 화면에서는 선택한 상담사가 공개한 인원으로 신청하고 본인 예약에서 접수 금액을 확인한다.

- 고객이 FAQ에서 부가서비스를 문의하면 같은 문의방에서 상담사의 견적을 검토할 수 있다. 상담사는 수락·거절·철회 결과를 자신의 견적 목록에서 확인한다. 수락 후 청구 요청은 내부 상태로만 기록한다.

- 상담사는 본인 후기에서 답변을 쓰고 심사용 주소와 별도로 방문 안내를 작성한다. 관리자가 그 안내를 게시하면 고객이 소개에서 읽을 수 있다. 상담노트 제공 대상으로 지정된 프로필은 지원 표시를 게시하거나 철회할 수 있다. 직원 로그인을 거쳐 달력을 열 때 선택한 날짜가 보존된다.

- 관리자는 입점 심사에서 작성 중인 보완 메모를 전환 전에 확인하고 원래 신청에만 저장한다. 회원은 공개 정책을 읽고 이메일 수신 선택을 바꾸며, 시험 참여자로 배정된 경우 자기 상담권을 교환하고 다시 조회한다.

- 커뮤니티에서는 내 활동을 다시 열고 공개 전망의 작성자와 사진, 인기 주제별 목록, 상담사 대표 후기의 다음 페이지를 확인할 수 있다.

## 원본 ID별 근거

| 원본 | 사용자 동작 | 남은 수락 조건 | 구현 및 증거 |
|---|---|---|---|
| CM-0025-01 | 홈의 상담권 메뉴에서 명시적으로 공개한 시험 교환 대상만 확인하고 로그인 후 같은 목록으로 돌아온다. | 실제 운영 자격·상담사 가격·혜택 배지, 적용 가능한 예약과 취소·회수 기준을 확인해야 한다. | src/components/trial-consult-passes.tsx · src/routes/benefits.tsx · src/lib/benefits.functions.ts · docs/evidence/continuous-local-2026-11-30/passes-browser.json |
| CM-0026-01 | 합성 고객이 자신에게 배정된 시험 상담권을 교환하면 지갑에 한 번만 기록된다. 새로고침·재로그인으로 다시 읽고 다른 고객에게 보이지 않는 것을 확인한다. | 운영 교환 비율·기간·대상 설정, 실예약 사용·취소·환원, 공식 Auth·API 대조가 남는다. | src/components/trial-consult-passes.tsx · src/lib/benefits.functions.ts · supabase/migrations/20261130090000_trial_consult_passes.sql · docs/evidence/continuous-local-2026-11-30/passes-browser.json |
| CM-0103-01 | 합성 선발 안내 초안은 공개 검색에 나타나지 않는다. 시험 관리자가 게시한 후에는 비회원이 실제 FAQ에서 키보드로 열고 새로고침·다른 질문 선택·입점 신청 이동을 할 수 있다. | 실제 다온 선발 기준과 승인된 운영 답변, 개별 심사 기록과의 연결·공식 환경 검증이 남는다. | src/components/support-faq-browser.tsx · src/components/support-content.tsx · src/lib/support.functions.ts · docs/evidence/continuous-local-2026-11-30/policy-browser.json |
| CM-0036-04 | 자격을 명시 게시한 상담사 카드에 상담노트 지원 표시가 보이며, 소개를 열어 같은 공개 상태를 확인한다. 철회 후 같은 카드에서 표시가 사라진다. | 원본은 상담노트와 할인·남은 수량 등 여러 카드 표시를 함께 관찰했다. 공식 API·운영 자격 및 원본의 AI 노트 제공·전체 카드 조건은 별도다. | src/components/catalog-ui.tsx · src/lib/catalog.functions.ts · supabase/migrations/20261130070000_catalog_note_filter.sql · docs/evidence/continuous-local-2026-11-30/note-profile-browser.json |
| CM-0042-05 | 목록의 상담사 카드를 누르면 공개 상담노트 지원 표시가 소개 상단에도 보인다. 초안 자격만 있는 경우와 게시 철회 후에는 같은 주소를 다시 열어도 표시가 없다. | 공식 Auth·PostgREST, 실제 운영 자격과 AI 노트 제공 여부 및 원본 상단의 나머지 정보는 별도 검증한다. | src/routes/counselors.$tarotistId.tsx · src/components/catalog-flow.test.tsx · src/lib/catalog.functions.ts · docs/evidence/continuous-local-2026-11-30/note-profile-browser.json |
| CM-0053-02 | 상담사 소개의 대표 후기를 눌러 최신 목록에서 그 후기가 실제 위치한 페이지·본문·답글을 확인하고 소개로 복귀한다. 숨김·삭제된 후기는 새 공개 조회에서 빠진다. | 원문의 전체 후기 분류·운영 글과 공식 PostgREST에서 같은 페이지를 대조하는 검사가 남는다. | src/components/review-highlights.tsx · src/components/review-library.tsx · src/routes/reviews.tsx · src/lib/review-library.functions.ts · docs/evidence/continuous-local-2026-11-30/featured-browser.json |
| CM-0081-01 | 같은 계정의 권한 재확인 중 비공개 필드를 숨기고 확인 후 입력을 복원한다. 다른 휴가·새 휴가로 이동을 취소하면 제목과 시간이 남고, 충돌 시 최신 변경을 확인한 뒤 선택한 휴가만 수정한다. | 공식 Auth·메인 예약 환경의 일치와 실제 운영 휴가 정책·복귀 시각·외부 알림은 미확인이다. | src/routes/counselor-alerts.tsx · docs/evidence/continuous-local-2026-11-30/vacation-draft-browser.json |
| CM-0197-02 | 관리자가 검토 중 다른 신청을 선택했다가 취소하면 메모·검토 상태·입력 초점이 유지된다. 전환을 확인하면 원래 초안을 비우고, 검토 안내를 저장한 신청인과 관리자가 같은 결과를 읽는다. | 공식 Auth·API를 통한 관리자와 신청인 검증, 실제 심사 절차·운영 안내 및 계약·등록은 별도다. | src/components/counselor-onboarding.tsx · src/components/counselor-onboarding.test.tsx · docs/evidence/continuous-local-2026-11-30/admin-review-browser.json |
| CM-0034-01 | 담당 상담사와 관리자는 자격이 준비된 프로필의 공개 표시를 켜거나 철회한다. 고객은 지원 표시가 게시된 상담사만 골라 소개를 보고 필터를 유지해 복귀할 수 있다. | 합성 자격 자료로 확인했다. 공개 자격 부여의 운영 기준과 승인, 공식 조회·권한, 실제 상담노트 녹음·전사·AI 처리는 별도다. | src/components/catalog-note-listing.tsx · src/components/catalog-ui.tsx · src/routes/counselors.tsx · src/lib/catalog.functions.ts · supabase/migrations/20261130070000_catalog_note_filter.sql · docs/evidence/continuous-local-2026-11-30/note-filter-browser.json |
| CM-0211-01 | 상담사 업무에서 담당 프로필의 기존 후기를 열어 답글을 작성한다. 권한 재확인 중 비공개 후기와 미저장 입력을 숨기고 같은 상담사 확인 뒤 복원한다. 한 번 저장한 답글과 이력을 새로고침·재로그인으로 다시 읽는다. | 원문의 하단 탭 전체 및 비활성 프로필의 업무 정책과 공식 Auth·API 검증은 남는다. | src/components/counselor-workspace-links.tsx · src/routes/tarotist-availability.tsx · docs/evidence/continuous-local-2026-11-30/counselor-reviews-browser.json |
| CM-0106-05 | 담당 상담사가 별도 장소 초안을 저장하고 관리자가 명시적으로 게시하면 그 상담사 소개에서만 문구가 보인다. 이전 탭 저장 충돌 때 입력이 남고 게시 철회 후에도 비공개 초안은 유지된다. | 공식 Auth·공개 RPC에서 초안 및 권한 경계를 대조하고 실제 운영자가 공개를 승인한 장소 자료가 필요하다. 비공개 심사 주소·지도·실제 방문 예약 및 결제는 이번 검증 범위 밖이다. | src/components/counselor-venue-editor.tsx · src/lib/counselor-venue.functions.ts · src/routes/counselor-profile.tsx · src/routes/counselors.$tarotistId.tsx · supabase/migrations/20261130050000_counselor_public_venue.sql · docs/evidence/continuous-local-2026-11-30/venue-browser.json |
| CM-0118-01 | 내가 쓴 글·댓글 단 글에서 로그인하면 목록의 게시판·정렬·검색·페이지가 보존된다. 상세 로그인과 목록 복귀, 새로고침과 다른 계정의 빈 목록도 확인한다. | 원문에 나온 커뮤니티 전체 메뉴 구성과 공식 격리 Auth·PostgREST에서 개인 활동 노출 및 이용 흐름 확인이 남는다. | src/lib/forum-editor-navigation.ts · src/components/community-forum.tsx · docs/evidence/continuous-local-2026-11-30/activity-browser.json |
| CM-0037-02 | 기간·참여자 기준을 채운 합성 공개 자료에서 실제 SQL 1위 주제를 선택해 지역 필터를 유지한 상담사 목록과 소개를 읽었다. 결과가 없는 2위 주제도 확인했다. | 공식 PostgREST와 운영 대상 집계, 자유 검색어 수집 범위 및 공개 정책은 확인이 남는다. | src/components/catalog-popular-topics.tsx · src/components/unified-search.tsx · src/lib/catalog-discovery.functions.ts · docs/evidence/continuous-local-2026-11-30/popular-browser.json |
| CM-0021-04 | 로그인의 약관 링크가 게시한 버전을 열고 비공개 초안을 숨긴다. 합성 관리자 게시 후 새로고침에서 새 버전을 읽고 읽기 실패 후 재시도할 수 있다. | 운영 약관·개인정보·마케팅 정책 승인·게시와 공식 격리 환경의 권한·버전 확인이 남는다. | src/components/public-document-library.tsx · src/routes/policies.tsx · src/lib/support.functions.ts · docs/evidence/continuous-local-2026-11-30/policy-browser.json |
| CM-0097-01 | 게시한 마케팅 정책에서 수신 설정을 연다. 소유 계정은 설정 편집 중 정책을 새 탭으로 읽어도 입력이 남고, 예약·결과·마케팅 설정을 저장한 뒤 새로고침과 재로그인으로 복원한다. 다른 계정은 자기 기본값을 읽는다. | 공식 Auth·API, 실제 운영 동의 문안과 외부 알림 전달에 반영되는지는 별도 확인한다. | src/components/public-document-library.tsx · src/components/member-settings.tsx · docs/evidence/continuous-local-2026-11-30/member-preferences-browser.json |
| CM-0097-02 | 게시한 마케팅 정책에서 수신 설정을 연다. 소유 계정은 설정 편집 중 정책을 새 탭으로 읽어도 입력이 남고, 예약·결과·마케팅 설정을 저장한 뒤 새로고침과 재로그인으로 복원한다. 다른 계정은 자기 기본값을 읽는다. | 공식 Auth·API, 실제 운영 동의 문안과 외부 알림 전달에 반영되는지는 별도 확인한다. | src/components/public-document-library.tsx · src/components/member-settings.tsx · docs/evidence/continuous-local-2026-11-30/member-preferences-browser.json |
| CM-0009-10 | 게시 중인 관계 콘텐츠를 홈에서 열고 로그인·세 번 선택·결과 저장·내 기록 재열람을 거친다. 응답이 끊겨도 같은 요청을 재확인하고 타인 계정에 기록을 노출하지 않는다. | 공식 격리 Auth와 앱 API에서 같은 흐름을 대조해야 한다. 별도 제공자 로그인이나 타인의 실제 마음을 판정하는 결과는 검증 범위에 포함하지 않았다. | src/components/home-relationship-entry.tsx · src/components/play-view.tsx · src/routes/play.$contentKey.tsx · docs/evidence/continuous-local-2026-11-30/relationship-browser.json |
| CM-0012-01 | 게시 중인 관계 콘텐츠를 홈에서 열고 로그인·세 번 선택·결과 저장·내 기록 재열람을 거친다. 응답이 끊겨도 같은 요청을 재확인하고 타인 계정에 기록을 노출하지 않는다. | 공식 격리 Auth와 앱 API에서 같은 흐름을 대조해야 한다. 별도 제공자 로그인이나 타인의 실제 마음을 판정하는 결과는 검증 범위에 포함하지 않았다. | src/components/home-relationship-entry.tsx · src/components/play-view.tsx · src/routes/play.$contentKey.tsx · docs/evidence/continuous-local-2026-11-30/relationship-browser.json |
| CM-0059-01 | 담당자가 자신의 예약 상담 접수 및 허용 인원을 설정하고 고객이 게시된 옵션을 확인해 예약한다. | 공식 격리 환경의 상담사·고객·관리자 조회와 동시 변경 검증, 원문의 실제 운영 서비스별 제공 시간·명칭·가격 확정이 남는다. | src/components/counselor-booking-option.tsx · src/routes/reserve.tsx · src/lib/booking-create.ts · docs/evidence/continuous-local-2026-11-30/booking-browser.json |
| CM-0059-02 | 고객은 상담사가 허용한 인원을 선택해 서버 계산 금액을 확인하고 예약한다. 저장 뒤 고객·상담사·관리자 화면에서 다시 읽는다. | 공식 격리 Auth와 앱 API에서 권한별 원장 대조, 운영 동반 인원·요금 결정과 실제 결제 검증이 남는다. | src/components/counselor-booking-option.tsx · src/routes/consult.tsx · src/routes/reserve.tsx · src/lib/booking-create.ts · docs/evidence/continuous-local-2026-11-30/booking-browser.json |
| CM-0211-05 | 내 담당 예약 내역에서 내가 제시한 견적을 열고 최신 서비스명을 선택하면 원래 문의방의 견적 내역이 열린다. 비공개 방과 다른 사용자의 견적은 포함되지 않는다. | 원문은 과거 공개 예시의 하단 탭이다. 현재 하위 검사는 상담사 업무의 견적 진입이며 전체 예시 메뉴·공식 권한·실제 청구는 별도다. | src/components/counselor-bookings.tsx · src/components/counselor-quote-rooms.tsx · src/routes/messages.$roomId.tsx · src/lib/inquiry-quotes.functions.ts · supabase/migrations/20261130060000_counselor_inquiry_quote_rooms.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0212 | 담당 상담사가 본인 허용 방에서 서비스명·제공 내용·굿 포함 여부와 금액을 입력해 제시한다. 성공 응답을 잃은 뒤 재시도해도 견적 행은 한 개다. | 공식 격리 Auth·API·SQL 연동, 운영 서비스·가격·취소 범위와 수수료·세금 정책 확인이 남는다. 시험용 허용 방 이외의 청구·입금·송금 및 운영 활성화는 보류한다. | src/components/inquiry-service-quotes.tsx · src/lib/inquiry-quotes.functions.ts · supabase/migrations/20261130020000_inquiry_service_quotes.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0213 | 고객이 표시된 금액·내용을 확인해 수락하거나 거절하고 담당 상담사가 새로고침해 같은 결정을 읽는다. | 공식 격리 Auth·API·SQL 연동, 운영 서비스·가격·취소 범위와 수수료·세금 정책 확인이 남는다. 시험용 허용 방 이외의 청구·입금·송금 및 운영 활성화는 보류한다. | src/components/inquiry-service-quotes.tsx · src/lib/inquiry-quotes.functions.ts · supabase/migrations/20261130020000_inquiry_service_quotes.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0215 | 담당 상담사가 수락한 견적에 시험 청구 요청 시각을 한 번 기록한다. 양쪽에서 같은 상태를 읽고 닫기와 재확인을 할 수 있다. | 공식 격리 Auth·API·SQL 연동, 운영 서비스·가격·취소 범위와 수수료·세금 정책 확인이 남는다. 시험용 허용 방 이외의 청구·입금·송금 및 운영 활성화는 보류한다. | src/components/inquiry-service-quotes.tsx · src/lib/inquiry-quotes.functions.ts · supabase/migrations/20261130020000_inquiry_service_quotes.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0110-02 | 공개 FAQ에서 선생님 찾기→소개→작명·부적·강의 등 부가서비스 문의로 진입하고 로그인 후 같은 상담사·목적으로 돌아온다. | 운영자가 승인한 부가서비스별 FAQ 문안, 게시·읽기 및 공식 격리 환경의 연결을 확인해야 한다. 공식 격리 Auth·API·SQL 연동, 운영 서비스·가격·취소 범위와 수수료·세금 정책 확인이 남는다. 시험용 허용 방 이외의 청구·입금·송금 및 운영 활성화는 보류한다. | src/components/support-faq-browser.tsx · src/lib/inquiry-purpose.ts · src/components/inquiry-purpose.tsx · src/lib/inquiry-chat.functions.ts · supabase/migrations/20261130030000_inquiry_addon_purpose.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0219-02 | 선생님 소개에서 부가서비스 문의를 고른다. 기존 방의 목적 변경은 고객이 확인하고 연관 예약을 유지한다. 허용 방에서 서비스 견적과 응답을 다시 읽는다. | 공식 격리 Auth·API·SQL 연동, 운영 서비스·가격·취소 범위와 수수료·세금 정책 확인이 남는다. 시험용 허용 방 이외의 청구·입금·송금 및 운영 활성화는 보류한다. | src/components/support-faq-browser.tsx · src/lib/inquiry-purpose.ts · src/components/inquiry-purpose.tsx · src/lib/inquiry-chat.functions.ts · supabase/migrations/20261130030000_inquiry_addon_purpose.sql · src/components/inquiry-service-quotes.tsx · src/lib/inquiry-quotes.functions.ts · supabase/migrations/20261130020000_inquiry_service_quotes.sql · docs/evidence/continuous-local-2026-11-30/quote-browser.json |
| CM-0204-01 | 상담사 로그인 화면에서 고객지원 전화 링크를 확인하고 입점 문의로 이동한다. 문의 주제를 유지한 로그인 복귀 링크를 확인한다. | 운영 연락처와 실제 기기·사람의 접근성, 공식 세션 복귀 및 외부 연락 여부는 보류한다. | src/routes/login.tsx · docs/evidence/continuous-local-2026-11-30/public-support.json |
| CM-0204-02 | 상담사 로그인 화면의 입점 안내를 열고 브라우저 뒤로 가기로 복귀한다. 입점 문의도 해당 주제로 열린다. | 입점 안내·신청 실제 제출, 인터뷰·승인·계약 등 운영 절차는 이 하위 검사와 별도다. | src/routes/login.tsx · docs/evidence/continuous-local-2026-11-30/public-support.json |
| CM-0021-01 | 푸터에서 상담사 예약 업무로 들어가 비회원 로그인 안내와 원 목적지 보존을 확인한다. | 다른 푸터 항목의 공개 문서 전체, 운영 전화·외부 채널·스토어 목적지와 공식 세션 복귀는 별도 확인해야 한다. | src/components/site-footer.tsx · docs/evidence/continuous-local-2026-11-30/public-support.json |
| CM-0119-02 | 경험담의 타로 분야를 선택한 뒤 자유 게시판으로 바꾸면 그 게시판에서 쓸 수 없는 분야가 해제된다. | 원문에서 관찰되지 않은 인기 산식과 운영 데이터 기반 결과, 공식 앱 API·소유 계정 재확인이 남는다. | src/components/community-forum.tsx · src/lib/forum.ts · docs/evidence/continuous-local-2026-11-30/community-browser.json |
| CM-0120 | 누적·7일·30일 공감 결과를 구별해 보고 두 번째 페이지의 글을 연 뒤 목록의 조건과 페이지를 다시 읽는다. | 기간별 결과는 합성 자료로 검사했다. 실시간 인기 산식·운영 공감 자료 및 공식 세션 연동은 미확인이다. | src/components/community-forum.tsx · src/lib/forum.ts · docs/evidence/continuous-local-2026-11-30/community-browser.json |
| CM-0142-02 | 오늘부터 필터에서 한국 날짜의 오늘 자료를 읽고 전일 자료는 제외한다. 의견 로그인 진입에서 현재 목록·필터·상세를 보존한다. | 실제 운영 전망 원문 및 공식 서비스의 목록·의견 작성·재로그인까지 연결한 통합 검사는 별도다. | src/components/intent-community.tsx · src/components/prediction-opinions.tsx · docs/evidence/continuous-local-2026-11-30/community-browser.json |
| CM-0143-01 | 전망 작성자의 공개 사진·프로필을 읽고 사진 로드 실패 시 이름과 프로필 링크를 유지한다. 비활성 프로필의 공개 제거도 확인한다. | 공식 Storage·Auth·카카오 공유 및 실제 운영 프로필의 공개 범위 확인이 남는다. | src/components/intent-author.tsx · docs/evidence/continuous-local-2026-11-30/community-browser.json |

## 같은 지문의 검사

- test PASS (종료 0). 443파일 3729/3729건, 누락·초과 0, 중복 0, skip 0. 각 분할 종료 0, 0.
- types PASS (종료 0). 
- lint PASS (종료 0). 오류 0 · 경고 32.
- build PASS (종료 0). 

중간 지문에서는 9개 파일의 서식 진단 41개가 나왔다. 해당 버전의 전체 테스트를 중단하고 형식을 수정한 후 최종 지문에서 처음부터 다시 실행했다. 두 번째 지문에서 443파일의 3,728개 중 3,727개가 통과했다. 기존 상담사 로그인 검사에서 날짜 복귀 누락을 찾아 보완했다. 입점 심사·장소 안내의 신규 hook 의존성 경고도 수정했다. 위 결과는 변경 후 다시 수행한 전체 검사다.

브라우저 시나리오 18개 실행 묶음, 100개 조건. 조건의 크기와 검사 층이 달라 단위 검사나 원본 수락 수에 합산하지 않는다. 공개 정책/지원은 실제 React Start 앱으로, 정책 RPC는 루프백 대역과 PGlite로 확인했다. 개인 화면은 실제 Edge/제품 컴포넌트, 시험 로그인·HTTP 및 임시 DB를 사용했다. 360·390·768·1365px와 100/200% 글자 검사는 각 증거의 관측값이다. 실기기 및 사용자의 보조기술 평가는 미실행이다.

| 증거 파일 | 확인 조건 | 기록된 레이아웃 행 | 종료값 |
|---|---:|---:|---:|
| activity-browser.json | 4 | 8 | 0 |
| admin-review-browser.json | 3 | 8 | 0 |
| booking-browser.json | 8 | 16 | 0 |
| community-browser.json | 7 | 40 | 0 |
| counselor-reviews-browser.json | 7 | 8 | 0 |
| featured-browser.json | 5 | 16 | 0 |
| member-preferences-browser.json | 3 | 8 | 0 |
| note-filter-browser.json | 4 | 8 | 0 |
| note-management-browser.json | 5 | 16 | 0 |
| note-profile-browser.json | 4 | 24 | 0 |
| passes-browser.json | 4 | 16 | 0 |
| policy-browser.json | 5 | 8 | 0 |
| popular-browser.json | 4 | 16 | 0 |
| public-support.json | 5 | 8 | 0 |
| quote-browser.json | 11 | 88 | 0 |
| relationship-browser.json | 12 | 48 | 0 |
| vacation-draft-browser.json | 4 | 8 | 0 |
| venue-browser.json | 5 | 16 | 0 |

최종 시험 실행별 업무 내역이다. 새 PGlite를 사용하는 실행 간의 행 수는 누적 사용자 건수로 더하지 않는다. 관계 결과 새 행 3개, 같은 저장 재확인 1회, 기존 기록 조회 8회. 미결제 예약 1건(3명, 30분, 90,000원). 견적 3건, 결정 3건, 내부 청구 요청 시각 1건, 견적 목록 조회 21회. 입점 심사의 준비용 초안 2건·제출 2건과 실제 관리자 보완 안내 1건을 구별했다. 공개 장소·노트 표시, 상담권 교환과 회원 설정 등은 아래 해당 실행의 수치로 확인할 수 있다.

## SQL과 환경

호스트 Docker Linux 엔진 조회 종료 1, loopback 55431·55432·55433 연결 거절. 공식 Auth 로그인 0, 공식 PostgREST 요청 0, 메인 SQL 적용 0, 메인 업무 쓰기 0. 소스 SQL Supabase 176 + Drizzle 4 = 180개. 별도 검증 SQL 3개. 메인 169·pagination 141은 과거 확인값이며 이번 적용 이력은 읽지 못했다.

한 임시 PGlite DB에 선행 파일 30개와 이번 추가 파일 9개를 원문 순서로 함께 적용했다. migration-chain.json에 순서·원문 SHA·동작 확인이 있다. 기반 역할·Auth·Storage는 시험 fixture로 준비했다.

supabase/migrations/20261130010000_counselor_booking_option.sql

supabase/migrations/20261130020000_inquiry_service_quotes.sql

supabase/migrations/20261130030000_inquiry_addon_purpose.sql

supabase/migrations/20261130040000_current_public_policy.sql

supabase/migrations/20261130050000_counselor_public_venue.sql

supabase/migrations/20261130060000_counselor_inquiry_quote_rooms.sql

supabase/migrations/20261130070000_catalog_note_filter.sql

supabase/migrations/20261130080000_featured_review_page.sql

supabase/migrations/20261130090000_trial_consult_passes.sql

별도 승인 대기 범위는 정지한 두 Docker VHDX의 F: 백업과 SHA-256 대조, 이후 서명 검증한 기존 Docker Desktop 4.97.0 동일 버전 사용자 설치 복구다. 승인 후 메인 Compose local-daon-compose-20261027, 기존 DB identity 7701201586575544354, 서비스 10개·loopback·이력/기존 SQL 해시를 먼저 확인한다. 20261115010000_review_library_style_filter.sql, 20261129010000_benefit_point_history.sql 및 이번 추가 파일에서 실제 미적용분만 확인한다. 별도 pagination은 분리한다.

결제·환불·PG TEST·외부 웹훅, OAuth 활성화·외부 AI·메일/SMS, 유료 호출·배포·공개 터널 0건. 최초 발급 응답 유실 후 조회 secret=null 자동 복구는 미해결. 원음 개별 만료의 직접 귀속과 받은 파일 회수도 미입증. 24시간 환불 문구와 처리 기준의 운영 승인도 남는다.

## 다음 작업

현재 설정·가격·검증은 ‘예약 상담 30분’에 연결된다. 원본 CM-0063-02의 ‘채팅 15분’에서 독립적으로 시험할 수 있는 방식·시간 선택과 자료 보존을 확인한다. 실제 제공 방식·시간·가격이 확인될 때까지 공개 상품 등록이나 유료 채팅 제공을 전제로 하지 않는다.

CM-0106-04 현재 문의 목적의 ‘전화 상담 문의’는 일반 대화를 여는 기능이다. 원장의 전화 연결 요청·취소 상태, 서버의 상담사·고객 확인과 재조회는 별도 구현 근거가 없다. 시험 허용한 상담사·고객만 같은 연결 요청을 읽고 철회하도록 합성 provider 및 로컬 원장 경계를 설계한다. 일반 문의의 전화 서비스 안내와 기본 비활성을 보존한다.

역할별 남은 행동, 필요한 운영 결정과 파일·검사 시작점은 [남은 작업](evidence/continuous-local-2026-11-30/remaining-by-role.md)에 정리했다.

전체 구현 및 원본 수락은 진행 중이다. 분류 원장에 남은 A의 기존 집계와 행수 차이는 requirement-readback.json의 classificationReadback에서 보존했다. 각 기능의 공식 통합 잔여 및 사업 정책은 위 표 참조.

## 검토 방법

evidence/continuous-local-2026-11-30/checks.json에서 원명령·시각·양쪽 지문·종료값과 분할 파일 목록을 확인할 수 있다. 개별 브라우저 JSON은 작업·재조회·시험 계층에 대한 실행 기록이다. 작은 전달본의 DAON_FOR_CHATGPT.txt/TEST_SOURCES.txt/SOURCE_BASELINE.diff에서 변경 원문과 SQL을 확인할 수 있다. ZIP은 생성·재추출 후 exports의 별도 영수증에서 판정한다.


---

## 이전 체크포인트 기록

# ChatGPT 전달용 · 2026-11-30 · 내 후기와 문의방 예약 취소

지시문 기준 457b093e4dbb0317df0b2f56d3c2a61efd39d9fac94dede7ea422d25450e9296 → 실제 시작 ab70da82f7289c869f5a71696ffad4a8c8c0720ef659e84f643453d039b98d1f → 최종 5485677739544ebb8914d67b939955b11bf71015cb27180f01c4cd6c73dfb94f. 시작 시점에 이미 개인 후기 URL과 빈 페이지 복구가 구현돼 있었다. 원본 457b093e를 별도 임시 DB에서 직접 실행해 마지막 삭제 후 카드와 이동 수단이 모두 사라짐을 재현했다. 그 뒤 적용된 파일은 보존했다. 작업·제품 루트 모두 Git 메타데이터가 없었다.

문의방 → 더보기 → 연결된 예약의 날짜·시간 확인 → 예약 취소 → 정책 확인·동의 → 예약 취소. 확인창만 닫으면 대화와 작성 중인 메시지를 유지하고 선택했던 예약에 키보드 포커스를 돌려준다. 입금 전 예약 취소를 확정하면 해당 건만 취소된다. 상담사는 연결된 예약을 열어볼 수 있다.

마이페이지 → 내 후기에서 전체·후속·비공개 필터와 페이지를 골라 로그인하거나 새로고침하고 뒤로·앞으로 이동해도 같은 조건을 복원한다. 11개 중 2페이지의 마지막 후기를 삭제해 10개가 남으면 ‘첫 페이지로’를 눌러 같은 필터의 10개를 볼 수 있다. 전체 0건·조회 실패·읽는 중은 별도 상태다. 계정을 전환하면 이전 계정의 카드·편집 초안·늦은 응답을 가린다.

CM-0089-04는 my-reviews.tsx, MyReviewLibraryPage/OwnReviews, getMyReviewLibraryFn, 기존 list_my_consultation_reviews를 재사용했다. 이번에 이 경로의 제품 파일 수정은 0건이다. CM-0218-02는 InquiryLinkedBookings에서 현재 사용자·방의 상담사·연결 ID로 예약을 좁힌 뒤 useCancelBooking과 CancelBookingModal로 넘긴다. runCancelBooking은 선택 화면의 기대 계정과 인증 계정을 대조한다. 기존 cancel_booking의 소유권 검사와 행 잠금을 사용한다. 결제사 확인이 남은 응답은 별도 문구로 표시한다. 결제사 환불 성공은 검사하지 않았다.

최종 동일 지문에서 전체 438개 파일 3676/3676, 관련 12개 파일 290/290 통과. 전체 분할 실행은 파일 누락·중복·skip 0개다. TypeScript·ESLint·Vite 빌드 종료값 0, lint 오류 0개·경고 32개다.

설치된 Edge와 임시 PGlite에서 제품 화면·서버 처리·SQL을 거친 내 후기 14/14, 문의방 8/8. 인증과 HTTP 전송에는 시험 대역을 사용했다. 별도로 실제 React Start 응답에서 개인 후기 2/2, 선물함 회귀 2/2가 private, no-store 및 Vary: Authorization을 반환했다. 이 검사의 인증 문맥과 RPC도 합성이다. 360px·글자 200%와 키보드를 검사했고 실물 단말·사람의 보조기술은 미실행이다. 검사용 서버와 Edge를 종료하고 포트가 닫힌 것을 확인했다.

최종 임시 DB에서 후기 본문 수정 1·삭제 1, 후속 후기 신규 1·삭제 1, 태그 저장 1회가 성공했다. 원 후기 신규 작성 0회, 쓰기 재전송 0회. 목록·편집·확장 재조회는 48·8·8회, 읽기 재시도 1회다. 문의 시험용 예약 3건·방 3개·메시지 1건을 준비했다. 고객이 고른 미결제 예약 1건만 새로 취소했고 재전송은 0회, 정상 예약 조회는 6회다. 나머지 2건은 미결제를 유지했다. 메시지 전달 위치 기록 5회와 읽은 위치 호출 3회를 취소 쓰기와 따로 집계했다. 과거 지문의 삭제 재현 1건은 별도 임시 DB다.

첫 실패도 보존했다. 후기 검사에서 저장한 태그가 카드에 반영되기 전에 화면을 새로고쳤고, 문의 권한 검사에서는 실제 비참여 거부에 표시되는 일반 오류 문구와 시험의 예상 문구가 달랐다. 저장한 태그가 카드에 표시되는 시점 및 DB 거부 원인·화면 차단을 확인하고 고정 지문에서 재실행했다. 중간 실행은 최종 합계에서 제외했다.

소스 마이그레이션은 Supabase 167개 + Drizzle 4개다. 별도 검증 SQL 3개는 제외했다. 메인 169개·pagination 141개는 마지막 확인 기록이다. 복구 후 기존 DB identity 7701201586575544354와 이력·파일 해시를 대조하고 20261115010000_review_library_style_filter.sql, 20261129010000_benefit_point_history.sql을 순서대로 확인해 미적용분만 적용한다.

기존 메인 Docker Linux 엔진 연결은 종료값 1이었다. WSL2 docker-desktop은 정지 상태이고 loopback 55431·55432·55433의 연결이 모두 거절됐다. 이번 공식 Auth 로그인·PostgREST 조회·메인 업무 쓰기·메인 SQL 적용은 각각 0이다.

기존 메인을 복구할 때 필요한 최소 별도 승인 범위는 정지한 D:의 두 Docker VHDX를 별도 물리 디스크 F:에 백업하고 원본·사본 크기와 전체 SHA-256을 대조한 뒤, 서명이 유효한 기존 Docker Desktop 4.97.0 설치물로 같은 버전의 사용자 설치를 한 번 복구하는 것이다. D: 데이터와 별도 pagination 환경을 보존한다. 설치 등록 변경, 백업, 재설치는 이번에 실행하지 않았다.

공식 환경에서 재개할 검사는 쿠폰함의 본인 자료·빈 지갑·계정 전환, 관리자 문의 상태·감사 기록·오래된 수정 거부, 공개 후기 스타일·대표 스타일·건수, 홈 운세 저장·재로그인·삭제, 포인트 잔액·페이지·계정 전환, 내 후기 페이지 복귀, 문의방의 본인 예약 취소, 공개 문서·운영시간 조회다. 시험 계정에 필요한 기존 자료가 없으면 해당 양성 조건을 미실행으로 기록한다.

원본 216행·497요구·118그룹. 요구 구현 178 / 부분 282 / 미구현 37. 그룹 52 / 58 / 8. 누적 원본 전체 수락 PASS 7 / NOT_RUN 490. 이번 두 ID는 로컬 하위조건을 확인해 PARTIAL 유지, 새 원본 전체 수락 0건이다.

다음 독립 작업 후보는 CM-0009-10(연관 CM-0012-01)이다. src/routes/index.tsx의 HomePage는 놀이터 목록으로 연결한다. 홈에서 기존 ‘관계 정리’ 콘텐츠를 직접 고를 수 있도록 진입점을 연결하고, src/routes/play.$contentKey.tsx의 Page와 src/components/play-view.tsx의 PlayDetailPage를 재사용한다. 비회원이 홈에서 진입해 로그인한 뒤 같은 콘텐츠를 열고, 기존 세 선택을 마치고 결과를 저장한 뒤 재로그인해 자기 결과만 다시 보는 과정을 확인한다. 세 선택·결과·본인 기록은 이미 있다.

최초 발급 응답 유실 뒤 조회 secret=null 자동복구는 미해결이다. 원래 음성의 개별 만료 귀속과 이미 내려받은 파일 회수도 미입증이다. 사진·복구·네이버 키·시험 수신함의 기존 승인 범위를 유지했다. 운영·실사용자·실계좌·실거래·PG TEST·웹훅·외부 AI/OAuth·발송·배포·공개 터널 작업은 0건이다.

[전체 검사·종료값](evidence/review-inquiry-2026-11-30/checks.json) · [후기 브라우저](evidence/review-inquiry-2026-11-30/own-reviews-browser.json) · [개인 응답 헤더](evidence/review-inquiry-2026-11-30/own-reviews-headers.json) · [문의 브라우저](evidence/review-inquiry-2026-11-30/inquiry-browser.json) · [원장 대조](evidence/review-inquiry-2026-11-30/requirement-readback.json) · [Docker 실행 상태](evidence/review-inquiry-2026-11-30/runtime.json) · [복구 점검](evidence/review-inquiry-2026-11-30/recovery-preflight.json)

---

## 이전 체크포인트 원문

# 2026-11-30 · 영상 소개에서 뒤로

공개 목록에서 영상 소개를 열고 ‘뒤로’를 누르면 목록으로 돌아간다. 내 시청 기록에서 영상 제목이나 ‘이어보기’를 눌렀다면 내 기록으로 돌아간다. 주소를 복사해 새 탭에서 열면 공개 목록으로 돌아간다.

시청 기록에서 소개를 열 때 해당 영상 ID를 브라우저의 현재 방문 기록에 보관한다. 소개 화면은 이 값과 현재 영상 ID가 일치할 때 ‘뒤로’를 시청 기록에 연결한다. 주소에는 진입 경로나 계정 정보를 추가하지 않는다. 제품 변경은 src/components/videos-view.tsx이며 src/components/videos-view.test.tsx에 회귀 검사를 추가했다.

시청 기록에서 연 소개를 새로고침한 뒤에도 원래 탭은 내 기록으로 돌아갔다. 같은 주소를 새 탭에 연 회원은 공개 목록으로 돌아갔다. 시험 회원 A와 B의 기존 시청 위치는 각각 3초와 7초로 유지됐다. 실제 Edge와 TanStack 라우터에서 합성 로그인, 임시 PGlite 및 제품 SQL을 사용했다. 시험 자료 준비 쓰기 7건, 화면을 오가는 동안 업무 쓰기 0건이었다. [시청 기록 및 직접 주소 검증](evidence/video-back-2026-11-30/browser.json)

별도 Edge 검사에서는 실제 앱과 제품 비회원 AuthProvider, loopback REST 시험 서버를 사용했다. 목록에서 Enter로 ‘뒤로’를 선택하고, 같은 소개를 새 탭에서 직접 연 경우에도 공개 목록이 열렸다. [공개 앱 검증](evidence/video-back-2026-11-30/public-menu.json)

새로고침 후 클릭은 내 기록으로 이동해도 링크 주소는 공개 목록으로 남는 문제를 재현했다. 서버와 브라우저가 첫 화면을 같은 주소로 그리고 브라우저가 방문 기록을 복원한 뒤 링크를 갱신하도록 수정했다. 실제 앱에 시험용 방문 경로만 주입해 새로고침했고, 링크 주소와 클릭 도착지가 모두 /videos/history인지 확인했다. [수정 전 재현](evidence/video-back-2026-11-30/hydration-before-fix.json) · [수정 후 검증](evidence/video-back-2026-11-30/hydration.json)

전체 438개 파일 3671/3671개 통과. 관련 검사 118/118개 통과. 타입 검사·빌드·lint가 종료값 0으로 끝났으며 lint 경고는 32개였다. 최종 소스 지문 `ab70da82f7289c869f5a71696ffad4a8c8c0720ef659e84f643453d039b98d1f`. [명령과 결과](evidence/video-back-2026-11-30/checks.json)

CM-0178의 ‘뒤로’ 하위조건을 로컬에서 확인했다. 원본 CM-0178 전체 판정은 PARTIAL이다. 원본 216행·497요구·118그룹을 유지한다. [요구사항 원장](evidence/video-back-2026-11-30/requirement-readback.json)

메인 로컬 Docker Linux 엔진 및 세 포트에 연결할 수 없어 이번 공식 Supabase Auth·PostgREST 검증은 보류했다. 메인 DB 변경·결제·배포는 각각 0건이다. 기존 격리 Supabase가 복구되면 소유 시험 계정으로 영상 소개의 세 복귀 경로와 본인 기록을 공식 Auth·PostgREST에서 다시 확인한다. [실행 환경](evidence/video-back-2026-11-30/runtime.json)

---

## 이전 마이페이지 영상 목록 체크포인트

# 2026-11-30 · 마이페이지 영상 목록

마이페이지 → 영상 목록 → 게시된 영상의 소개 보기. 비회원과 회원이 같은 공개 목록에서 영상을 고른다. 바로 옆 시청 기록을 누르면 비회원에게는 로그인 안내가 뜨고, 회원에게는 본인 기록과 이어보기 버튼이 보인다.

MyPageMenuLinks에 공개 /videos 링크를 연결했다. 개인 기록은 기존 /videos/history를 사용한다. 목록에서 소개 보기를 누르면 VideoDetailPage가 선택한 ID로 공개 소개를 읽는다. 기록에서 이어보기를 누르면 같은 소개 화면이 회원의 저장 위치를 읽는다. 제품 변경은 src/routes/mypage.tsx, 회귀 검사는 src/routes/mypage.guest-menu.test.tsx다. 기존 서버 함수와 SQL을 재사용했다.

### 로컬에서 확인한 결과

- 빈 Edge 프로필과 실제 제품 라우터·AuthProvider로 공개 목록, 선택한 제목과 소개, 개인 기록의 로그인 복귀 주소를 검사했다. 제품 videoListFn·videoGetFn에서 loopback REST 시험 서버의 합성 공개 행을 읽었다. 비회원의 개인 기록 RPC 호출은 0회였다. [실제 앱의 비회원 동작](evidence/video-entry-2026-11-30/public-menu.json)
- 별도 Edge 검사에서 두 계정이 합성 로그인했고, 기존 SQL은 임시 PGlite에서 실행했다. 준비 쓰기 7건은 영상 초안 3건·공개 2건·기존 시청 위치 2건이다. 비회원과 회원 모두 선택한 공개 소개를 열었다. 회원 A는 시청 기록에서 ‘이어보기’로 자신의 3초 위치를 열었고 회원 B는 별도 영상의 7초 기록만 봤다. 미게시 영상은 목록과 직접 주소에서 노출되지 않았다. 실제 메뉴·소개·기록 방문 중 업무 쓰기는 0건이며 전후 DB가 같았다. 검사용 브라우저·임시 DB·서버를 닫았다. [회원·시청 기록과 시험 자료](evidence/video-entry-2026-11-30/browser.json)
- 공개 앱 동작 4/4와 회원·시청 기록을 포함한 Edge 검사 9/9가 통과했다. 최종 지문 `181a8930d2f0da138cbb310979953101ad4977d1912cf82d0c0268e33dcc9a3b`. 전체 438파일 3666/3666, 관련 검사 113/113. 타입 검사·lint·빌드 종료값은 모두 0이며 lint 경고는 32개다. 전체 검사 파일 누락·중복·건너뜀은 0개였다. 메뉴 연결 전 실패도 별도로 기록했다. [검사 명령과 분할별 결과](evidence/video-entry-2026-11-30/checks.json)

기존 Docker Linux 엔진 파이프가 없고 메인 격리 환경의 세 loopback 포트가 닫혀 있어 공식 Supabase Auth·PostgREST 검증은 보류했다. 마이그레이션 171개 중 이번 메인 적용은 0개다. 운영 DB·결제·외부 호출·배포 변경은 0건이다. [런타임 검사](evidence/video-entry-2026-11-30/runtime.json)

원본 CM-0083-12에서는 공개 마이페이지 메뉴의 진입 동작을 수락했다. 원본 216행·497요구·118그룹 중 구현 178 / 부분 282 / 미구현 37, 누적 원본 PASS 7 / NOT_RUN 490. [요구 원장](evidence/video-entry-2026-11-30/requirement-readback.json)

다음 후보 CM-0178. 영상 소개의 뒤로 동작을 목록 또는 내 시청 기록의 진입 경로와 연결한다. 공개 목록에서 연 소개는 목록으로, 본인 시청 기록에서 연 소개는 해당 기록으로 돌아간다. 직접 받은 소개 주소에서도 안전한 내부 목록을 열 수 있다.

---

## 이전 상담사 입점 체크포인트 원문

# 2026-11-30 · 마이페이지 상담사 입점

하단 마이페이지 → 상담사 입점 → 공개 안내 → 로그인 → 신청서 작성. 입점 문의·자주 묻는 질문으로 이동할 때 취소하면 작성 중인 내용이 그대로 남고, 이동을 확인하면 선택한 화면이 열린다. 임시저장 후에는 본인 계정으로 다시 로그인해 초안과 현재 심사 상태를 열 수 있다.

이전 지문 `e7877ec7fb4b059a2223b02d2d5aec1e13c8ce31c5ed6049eca10ca9e2a02d87`에서, 공개 마이페이지에는 입점 메뉴가 없고 신청 도중 입점 문의와 FAQ를 누르면 확인 없이 이동해 뒤로가기 후 입력이 사라지던 동작을 재현했다. 이번 소스 지문은 `4e6d94d44204548e9bd68d486e0a5d387558b7afa023211d913603383493659b`이다.

마이페이지에 기존 /counselor-apply 링크를 연결했다. ApplicationEditor는 기존 useUnsavedChanges를 사용해 저장 중 이동을 막고, 미저장 내용이 있을 때만 이탈 확인을 띄운다. 본인 조회·임시저장·제출·철회 요청은 신청서를 연 계정과 인증 계정을 먼저 대조한다. 기존 저장·심사 RPC와 SQL을 재사용한다.

인증 계정 확인값은 서버로 보내는 요청에만 넣었다. 임시저장·제출·철회의 중복 방지용 요청 번호를 구할 때는 예전과 같은 입력을 사용한다. 직전 버전에서 응답을 받지 못한 세 요청의 번호를 재사용하는지도 원래 형식의 시험 자료로 확인했다.

### 실제 확인한 동작

- 실제 제품 Vite 라우터·AuthProvider와 빈 모바일 Edge 세션에서 하단 마이페이지 → 상담사 입점 → 공개 안내 및 로그인 복귀 주소를 확인했다. [공개 메뉴](evidence/onboarding-entry-2026-11-30/public-menu.json)
- 신청자 및 관리자 업무에는 실제 Edge·제품 화면·현재 SQL이 실행되는 임시 PGlite와 합성 인증을 사용했다. 두 링크에서 취소한 뒤 텍스트 입력 9개와 상담실 ‘없음’이 유지됐다. 확인하면 선택한 문의·FAQ로 이동했고, 저장 전 내용은 브라우저 저장소·주소에 남지 않았다.
- 임시저장 1건 후 로그아웃·재로그인해 본인 초안과 임시저장 이력을 읽었다. 다른 신청자에게는 초안이 보이지 않았다. 이어서 제출 1건과 합성 관리자 보완 요청 1건을 기록하고, 신청자의 재로그인·새로고침 후 보완 사유와 이력 3건을 DB와 대조했다. 이번 임시 업무 쓰기 3회, 중복 재전송 0회, 합성 로그인 6회였다. 신청자 조회 10회, 다른 신청자 본인 조회 1회, 관리자 조회 5회, 다른 신청에 대한 거부 1회였다. 검사용 서버·브라우저·임시 DB를 닫았다. [브라우저·SQL 검사](evidence/onboarding-entry-2026-11-30/browser.json)

Edge 공개 메뉴 5/5, 신청·재로그인·심사 10/10. 최종 소스의 전체 438파일 3666/3666 통과. 관련 검사 66/66, 타입·lint·빌드 종료값 0, lint 경고 32개. 전체 검사의 분할 간 누락·중복·건너뜀은 0개였다. 최종 성공 전의 실행 장애와 원래 지문 재현도 기록했다. [명령·검사 기록](evidence/onboarding-entry-2026-11-30/checks.json)

공식 격리 메인의 Docker Linux 엔진 파이프가 없고 세 loopback 포트 모두 연결이 거부됐다. 이번 공식 Supabase Auth 로그인·PostgREST 호출·메인 쓰기·메인 SQL 적용은 각각 0건이다. 마이그레이션 171개를 보존했다. 운영·결제·외부 호출·배포 변경은 0건이다. [엔진 검사](evidence/onboarding-entry-2026-11-30/runtime.json)

원본 CM-0083-18의 공개 메뉴 진입을 이번에 수락했다. 신청 업무 전체의 공식 Auth·DB 수락은 보류다. 전체 216행·497요구·118그룹. 구현 177 / 부분 283 / 미구현 37, 누적 원본 PASS 6 / NOT_RUN 491. [원장 대조](evidence/onboarding-entry-2026-11-30/requirement-readback.json)

다음 독립 항목은 CM-0083-12이다. MyPageMenuLinks에서 기존 공개 영상 목록 VideoListPage로 연결하고, 비회원 진입·영상 소개 이동·기존 시청 기록 링크를 함께 확인한다.

---

## 이전 내 후기·선물함 체크포인트 원문

# 2026-11-29 · 내 후기와 선물함

작업 루트 D:/daon-handoff-source-2026-10-17, 제품 루트 source. 시작 지문 `457b093e4dbb0317df0b2f56d3c2a61efd39d9fac94dede7ea422d25450e9296`을 직접 재계산해 직전 전달본과 일치함을 확인했다. 루트와 제품 루트 모두 Git 저장소가 아니었다.

## 고객이 이용하는 흐름

비회원이 마이페이지에서 내 후기를 누르면 바로 로그인 화면이 열리고, 로그인하면 본인 후기 첫 페이지가 열린다. 로그인한 고객은 메뉴에서 곧바로 목록을 본다. 전체·후속 후기 있음·비공개 필터와 페이지가 주소에 남아 새로고침·뒤로가기·앞으로가기 후에도 복원된다. 필터·페이지가 있는 개인 주소를 비회원으로 열면 보호 화면에서 로그인한 뒤 그 주소로 돌아온다. 11건 중 2페이지의 마지막 후기를 삭제해 10건이 되면 같은 필터의 첫 페이지로 이동할 수 있다. 후기 0개와 읽기 오류에는 각각 다른 안내가 나온다.

마이페이지 → 선물함 → 받은 선물·보낸 선물 → 페이지 이동. 재로그인 후 해당 탭·페이지를 다시 연다. 받을 수 있는 시험 선물을 수령하면 내 쿠폰함으로 이동할 수 있다. 보내기·수령·거절·취소에는 기존 시험 쿠폰과 선물 원장을 사용한다.

### 화면에서 DB까지

- **CM-0089-04**. MyPageMenuLinks → /my-reviews → route validateSearch 및 parseOwnReviewSearch → MyReviewLibraryPage·OwnReviews·OwnReviewCard → getMyReviewLibraryFn → public.list_my_consultation_reviews. 검색 조건을 필드별로 정규화하고 모바일/로그인/브라우저 이동에 같은 파서를 사용한다. 서버는 엄격한 입력을 검사한다. 서버의 인증 계정과 화면의 기대 계정을 대조하고, 기존 RPC가 후기 customer_id 및 예약 user_id를 모두 확인한다. hidden은 후기 hidden_at에만 대응한다. 화면 세션·필터·페이지가 바뀐 뒤의 지연 응답을 폐기한다. 기존 작성·수정·후속 후기·삭제 엔진과 공개 후기 목록은 재사용한다.
- 서버 세션이 만료되고 브라우저에 이전 사용자가 남은 경우도 재현했다. 로그인 페이지의 reauth=1이 자동 복귀를 멈추고 새 인증을 받는다. 인증 후 원래 필터와 페이지로 돌아온다. 복귀 목적지에는 재인증 표시를 넣지 않는다.
- **CM-0091-01/02/03**. 마이페이지 → /gifts → 선물함 화면 → giftDashboardFn·giftSendFn·giftRespondFn → benefit_gift_dashboard·benefit_gift_send·benefit_gift_respond. 새 고객 화면은 현재 계정을 함께 검사한다. 수령한 쿠폰과 이후 쿠폰함 조회는 각각 기록한다. 복귀 주소에는 탭과 페이지를 담는다.
- 본인 후기 목록 getMyReviewLibraryFn과 고객 선물함 giftDashboardFn의 정상 응답 및 기대 계정 불일치 오류 응답 4개에서 Cache-Control private, no-store 및 Vary Authorization을 확인했다. 설치된 TanStack 요청 처리기와 직렬화가 만든 Response를 사용했다. 이 검사의 인증 문맥과 DB 응답은 합성이다. [응답 헤더 검증](evidence/own-reviews-2026-11-29/response-headers.json)
- 후기 카드의 기존 편집기 BookingReviewEntry 및 후속 편집기 ReviewExtensionForm에서 수정·삭제를 이어간다. 개인 후기 목록의 현재 정의는 20261027130000_reference_review_library.sql이며, 후기 삭제는 20261026030000_reviews_presence_rankings.sql이다. 후기 변경 시 순위 캐시를 무효화하는 트리거 함수의 최종 정의는 20261027010000_rank_cache_safeupdate.sql에 있다. private.public_review_json은 20261030050000_reference_review_elapsed.sql이 최종 정의다. 선물 RPC는 20261029040000_reference_benefit_gifts.sql, 쿠폰함의 benefit_dashboard는 20261030040000_reference_counselor_coupons.sql의 최종 재정의를 따른다.

## 이번 검증

최종 지문 `e7877ec7fb4b059a2223b02d2d5aec1e13c8ce31c5ed6049eca10ca9e2a02d87`에서 Vitest 3660/3660개 통과. 두 독립 Node 샤드의 종료값은 0/0이며 검사 파일 438개, 누락·추가·중복·skip·todo 0개였다. TypeScript 종료 0, lint 오류 0개·경고 32개·종료 0, 로컬 Vite build 종료 0. 이번 전체 검사는 UTC 2026-11-29T14:00:39.011Z~2026-11-29T14:14:14.544Z에 실행했다. 이전 지문의 3616/3616은 역사 기록이다.

- 내 후기 Edge 13/13. 임시 기존 후기 수정 1건·후속 후기 삭제 1건·본 후기 삭제 1건, 신규 후기 0건·쓰기 재시도 0건. 목록 정상 조회 38회·편집 및 확장 조회 각각 6회와 6회. 계정 전환·초안 차단과 키보드·큰 글자 조작을 검사했다. [내 후기 증거](evidence/own-reviews-2026-11-29/reviews-browser.json)
- 선물함 Edge 6/6. 임시 DB에서 보내기 1건·수령 1건, 응답 유실 뒤 같은 보내기 요청 확인 1건. 선물 및 지갑 조회 11회. 양쪽 고객 화면의 이력과 수령 쿠폰을 확인했다. [선물함 증거](evidence/own-reviews-2026-11-29/gift-browser.json)

합성 로그인은 내 후기 4회, 선물함 3회였다. 실제 Supabase Auth 로그인은 0회였다. 브라우저·임시 DB를 닫고 두 시험 서버의 포트가 닫힌 것을 확인했다.

브라우저의 실제 화면·라우터, 임시 SQL 및 합성 신원으로 검사했다. 실제 Supabase 수락, 실물 단말과 사용자의 보조기술 검수는 미실행이다. 수정 전의 빈 페이지 재현과 수정 후 실행의 쓰기·재조회, 개발 중 실패와 최종 검사는 각 영수증에서 분리했다. [검사 명령과 실패 기록](evidence/own-reviews-2026-11-29/check-diagnostics.json) · [샤드별 파일 목록](evidence/own-reviews-2026-11-29/full-regression.json)

중간 지문 0bd4019c의 전체 검사는 3658/3660이었다. 기존 쿠폰함·포인트 화면의 링크 시험에서 reauth에 undefined가 함께 넘어가던 두 건을 발견해 공통 링크를 고쳤다. 기존 두 시험의 기대값을 유지하고 수정 후 위 최종 지문에서 전부 다시 실행했다.

최종 지문의 샌드박스 실행에서는 Git Bash가 Windows 개체 생성 권한 오류 0xC0000022로 종료해 재시도 스크립트의 검사 5개가 실패했다. 같은 파일을 호스트에서 다시 실행해 6/6을 확인했다. 첫 호스트 전체 실행에서는 Node 24.15.0의 V8 내부 오류로 두 번째 스레드 워커가 JSON을 쓰기 전에 종료됐다. 검사 파일을 독립 프로세스로 실행하는 Vitest 모드로 438개 파일을 처음부터 다시 실행했다. 검사 내용과 제한 시간은 동일하며 위 전체 결과는 마지막 실행 한 번의 값이다.

## 전체 범위와 재개

원본 216행·497요구·118그룹. 요구별 구현 176 / 부분 284 / 미구현 37. 그룹 52 / 58 / 8. 누적 원본 수락 PASS 5 / NOT_RUN 492. 이번 전체 수락 추가 0개. 이번에 선택한 4개는 로컬 하위 조건을 통과했다. 공식 환경에서의 원본 전체 검증은 BLOCKED 4개이며, 이번 미선택 493개는 NOT_RUN이다.

기존 Docker Desktop 4.97.0.244584, CLI 29.9.2가 설치되어 있다. 메인 Linux 엔진과 컨테이너 목록 조회는 종료 1로 실패했다. 실제 메인 신원·DB 이력·Auth/PostgREST/Storage 검사는 BLOCKED다. 이번 메인 신규 쓰기·동일 요청 확인·기존 자료 재조회·실제 로그인은 각각 0건이다. 소스 마이그레이션 171개(167+4), 별도 검증 SQL 3개. 추가·기존 SQL 수정 및 메인 적용 0개. 메인 169개·pagination 141개는 마지막 확인 값이다. [호스트 검사](evidence/own-reviews-2026-11-29/runtime.json) · [확인된 백업·복구 범위](DOCKER_RECOVERY_REVIEW_2026-11-29.md)

다음 독립 업무는 CM-0083-18의 마이페이지 → 상담사 입점 안내와 기존 본인 신청 복귀다. src/routes/mypage.tsx의 MyPageMenuLinks, src/components/counselor-onboarding.tsx의 OnboardingFrame·ApplicantWorkspace·ApplicationEditor를 확인한다. 신청 작성 중 문의로 이동할 때 입력 보존·이탈 취소를 검사하고, 저장한 본인 초안이 재로그인 후 다시 열리는지 확인한다. 기존 CM-0191 신청·제출 로직을 재사용한다.

운영 DB·실사용자·실거래·PG TEST·외부 웹훅·외부 AI/OAuth 활성화·메일/SMS·유료 호출·배포·공개 터널 변경 0건. 기존 사진키·네이버/복구 목적키 및 SMTP 승인 범위를 유지한다. 결제 최초 발급 응답 유실 뒤 secret=null 자동 복구는 UNRESOLVED, 원래 음성 만료의 특정 노트 귀속은 미입증 상태다.

[실행 원장](evidence/own-reviews-summary-2026-11-29.json) · [다음 작업](CODEX_NEXT_LOCAL_ACTIONS.md) · [재개 지시](CODEX_RESUME_PROMPT.md)

비압축 DAON_FOR_CHATGPT.txt에는 이번 제품 원문과 관련 SQL을, TEST_SOURCES.txt에는 회귀검사 원문을 수록한다. 이번 ZIP의 파일별 대조와 전체 SHA는 외부 exports의 이 차수 전달 영수증을 따른다.

---

## 이전 홈 운세·포인트 체크포인트 원문

# 2026-11-29 · 홈 운세 기록과 포인트 내역

소스 고정 2026-11-29T11:32:29.222Z

작업 루트는 D:/daon-handoff-source-2026-10-17, 제품 루트는 source다. 시작 지문 `b0aa6c9d79dae6e8165fa26d74e306061fba7341a7f18ab8fdf70f83119d6c2a`에서 현재 `457b093e4dbb0317df0b2f56d3c2a61efd39d9fac94dede7ea422d25450e9296`로 이어갔다. 기존 수정·SQL·자료를 보존했고 루트와 제품 루트에서 Git 저장소는 확인되지 않았다.

## 1. 이번에 달라진 클릭 흐름

| 화면 | 고객이 할 수 있는 일 |
| --- | --- |
| 홈 → 운세 기록 | 비회원은 로그인 후 선택해 둔 본인 기록이나 입력 화면으로 돌아온다. 양력 생년월일·출생시각 또는 시각 모름·선택적 성별·기록 이름을 입력하고 동의 후 저장한다. 상세에서 수정·삭제하거나 목록·홈으로 돌아갈 수 있다. 마이페이지와 놀이터도 각 출처로 돌아간다. |
| 저장·삭제 응답이 끊긴 경우 | 화면에서 동일 요청을 다시 확인한다. 서버가 이미 저장·삭제한 경우 처리 결과를 다시 받는다. 기록 상세와 목록은 각각 다시 읽을 수 있다. |
| 마이페이지 → 포인트 내역 | 기존 시험 혜택 대상 고객이 본인 잔액과 적립·사용·복원 내역을 페이지별로 본다. 로그인·새로고침 뒤에도 선택한 페이지를 유지한다. 허용되지 않은 계정, 변동 내역이 없는 페이지, 조회 오류가 각각 구별된다. |

이번에 상담사·관리자 전용 화면은 추가하지 않았다. 기존 관리자 문의 상태·감사, 공지·정책 게시본, 운영시간 반영의 공식 통합 검증은 아래 재개 순서에 있다.

## 2. 요구 ID와 코드 근거

- **CM-0011.** `HomePage`와 `MyPageMenuLinks`는 /fortune에 검증 가능한 from=home 또는 mypage를 보낸다. 놀이터의 기존 /fortune 주소가 기본값이다. `src/lib/fortune-navigation.ts`와 `resolveLoginRedirect`는 출처와 정규화한 recordId만 유지한다. `src/routes/fortune.tsx`의 Page → FortunePage → FortuneSession/FortuneEditor/FortuneDetails로 이어진다. 대문자 UUID도 운세와 궁합 양쪽에서 같은 기록을 다시 연다.
- **저장 근거.** 기존 `fortuneListFn, fortuneGetFn, fortuneSaveFn, fortuneDeleteFn`에 대응하는 서버 함수는 `src/lib/fortune.functions.ts`에 있다. 기존 인증 미들웨어, 본인 SQL의 목록·조회·저장·삭제, 요청 ID 및 revision을 재사용한다. 새 화면에서 보낸 expectedActorId와 인증된 계정이 다르면 저장·삭제 RPC 전 중지한다. 불확실한 응답은 입력을 잠그고 같은 요청을 재확인한다. 확정된 본인 기록 부재와 일시적인 통신 오류도 구별한다. 원래 저장 SQL은 `20261029030000_reference_fortune_records.sql`이다. 운세 해석·점수·음력 변환은 구현 범위 밖이다.
- **CM-0084-01·02·03.** `src/routes/mypage.tsx`와 `src/routes/benefits.tsx` → `BenefitsPage/PointHistory` → `benefitPointHistoryFn` → `public.benefit_point_history(integer)`. 새 SQL은 `20261129010000_benefit_point_history.sql`이다. 본인 시험 참여 조건과 기존 원장을 사용한다. 포인트 변동이 0인 이벤트는 제외하고 항목 20건씩 최신순으로 읽는다. 읽기에는 인증된 호출자의 신원과 요청 계정 대조, private/no-store 응답이 적용된다. 운영 보상값·일반회원 확대·현금 전환은 보류다.

## 3. 이번 검증과 미실행

| 검사 | 확인한 결과 |
| --- | --- |
| 운세 PGlite + Edge · 457b093e | 합성 세션·제어 HTTP 이동과 임시 SQL을 사용해 13개 조건 통과. PGlite RPC 호출 33회. A의 최초 저장 1·수정 1·삭제 1, 같은 생성/삭제 재확인 각 1. 삭제 뒤 생성 요청 재전송 거부, B의 조회·수정·삭제 거부, 이전 A 응답 폐기, 새로고침·재로그인·출처 복귀를 확인했다. 종료 시 이번 합성 기록 0건. |
| 포인트 PGlite + Edge · 457b093e | 4개 조건 통과. 합성 A의 63P, 포인트 변동 21건 중 첫 20건과 둘째 1건, 0P 이벤트 25건 제외. 새로고침 후 A/B 전환과 B 페이지 상태·본인 내역을 확인했다. 화면에서 발생한 포인트 신규 업무 쓰기 0건. |
| 좁은 화면과 큰 글자 | 360px 100·200%, 390px 200%, 768px 200%, 1365px 100%에서 홈 진입·복귀·입력·저장 동작의 가림과 가로 너비를 검사했다. 마지막 운세 실행의 캡처 6장 중 3장을 직접 열어 확인했다. 입력값이 보이는 3장은 전달본에서 제외했다. 실물 단말 및 사용자 보조기술 검수는 미실행이다. |
| 공식 메인 서비스 | 실제 로그인·메인 DB/API 신규 쓰기·기존 자료 재조회·같은 업무 요청 재시도 각 0건. 쿠폰의 양성 기존 자료·문의 경합·후기·운세·포인트·공개 안내의 실제 Auth/PostgREST 수락은 BLOCKED다. |

최종 동일 지문에서 전체 Vitest 3616/3616 · PASS, 파일 437/437개, 중복 0, 누락 또는 추가 없음, skip 0, todo 0, 종료값 0. UTC 2026-11-29T11:32:45.500Z ~ 2026-11-29T11:52:15.948Z. 독립 Node 두 프로세스에서 각각 격리 스레드 하나를 사용했다. TypeScript PASS(종료 0), ESLint PASS(오류 0, 경고 32, 종료 0), Vite build PASS(종료 0).

최초 6f37c096 지문에서 호환성 주소 파서에 대한 TypeScript 오류 TS2339를 확인했다. 기존 입력 파서를 재사용하도록 수정하면서 그 지문의 전체 실행을 중단했다. bb17c817 지문에서 로그인 복귀 회귀 132개, 실제 파일 라우트 두 종류와 PGlite UUID 대조가 통과했다. 해당 지문의 전체는 3615/3616으로 첫 분할 종료 1, 둘째 종료 0이었다. 이메일 로그인 실패 안내가 화면에 생긴 뒤 비밀번호 입력칸에서 안내로 초점이 옮겨지기 전 검사한 단언 1개가 실패했다. 단독 재실행은 9/9였고 Edge에서 렌더와 초점 이동 사이 1.9ms를 관측했다. 제품 동작은 보존하고 테스트가 같은 초점 조건을 기다리게 했다. timeout 변경은 없다. 최종 지문에서 전체를 새로 실행했다. 선택 검사와 이전 지문 수치는 최종 전체에 더하지 않는다.

검사별 명령·UTC·지문·종료값은 [이번 실행 원장](evidence/fortune-home-summary-2026-11-29.json)에서 대조한다. 직전 전달본의 3602/3602는 과거 기록이다.

합성 데이터, 쓰기·재시도 횟수와 모의 인증 경계는 [운세 화면 증거](evidence/fortune-home-2026-11-29/fortune-browser.json) · [포인트 화면 증거](evidence/fortune-home-2026-11-29/points-browser.json)에 기록했다.

## 4. 적용 상태와 남은 작업

소스 마이그레이션은 Supabase 167개와 Drizzle 4개, 합계 171개다. 별도 검증 SQL은 3개다. 이번에 포인트 조회 SQL 1개를 추가했고 메인 환경 적용은 0건이다. 메인 169개와 pagination 141개는 마지막 확인 기록이다.

216행·497개 요구·118개 그룹을 유지한다. 요구 구현 176 / 부분 284 / 미구현 37, 그룹 52 / 58 / 8, 누적 원본 전체 수락 PASS 5 / NOT_RUN 492. CM-0011과 CM-0084-01·02·03은 모두 PARTIAL이다.

CM-0089-04의 다음 대상은 마이페이지 → 내 후기 → 로그인 → 선택한 후기 목록 복귀다. `src/routes/mypage.tsx`의 `MyPageMenuLinks`와 `src/routes/my-reviews.tsx`의 기존 진입을 재사용한다. `src/components/review-library.tsx`의 `MyReviewLibraryPage`는 로그인 복귀 주소를 /my-reviews로 고정하고 `OwnReviews`는 필터와 페이지를 컴포넌트 상태로 보관한다. 전체·후속 후기 있음·비공개 필터와 페이지를 검증된 주소에 연결하고 새로고침·재로그인·A/B 전환 시 같은 조건에서 본인 후기만 보이는지 확인한다. 목록 본문과 계정 식별자는 복귀 주소에 담지 않는다. 기존 CM-0089-01의 목록 조회 및 후기 작성 흐름을 보존한다.

11월 29일 호스트 재확인 결과 Docker Desktop은 설치 등록 키를 찾을 수 없었고 Linux 엔진에 연결되지 않았다. 기존 소유 런처는 닫았다. DB·실제 Auth·PostgREST·Storage 현재 상태는 BLOCKED다. 검증된 기존 파일의 별도 백업과 동일 버전 설치기 실행 범위는 [Docker 복구 검토](DOCKER_RECOVERY_REVIEW_2026-11-29.md)에 있다. 엔진 복구 후 메인 컨테이너·DB 식별자와 적용 해시를 대조하고 [재기동 절차](LOCAL_ISOLATED_RESTART.md)를 따른다.

운영 DB, 실계좌, 실제 돈, PG TEST·웹훅, 외부 AI/OAuth·메일/SMS·유료 호출, 배포·공개 터널 변경은 0건이다. 네이버·복구 목적키와 수신함/SMTP의 승인 상태, 사진키를 보존했다. 가상계좌 최초 발급 응답 유실 뒤 secret=null 자동 복구와 원래 음성의 특정 노트 만료 귀속은 미해결이다.

ChatGPT용 검토본의 텍스트 파일명은 DAON_FOR_CHATGPT.txt다. 최종 ZIP의 생성·크기·해시는 전달 영수증에 기록한다. [화면 안내](CODEX_IMPLEMENTED_SCREEN_GUIDE.md) · [다음 작업](CODEX_NEXT_LOCAL_ACTIONS.md)

---

## 이전 후기 스타일·공개 문서 체크포인트 원문

# 다온신타로 · 2026-11-29 ChatGPT 전달 브리핑

2026-11-29. 실행 소스 지문 `b0aa6c9d79dae6e8165fa26d74e306061fba7341a7f18ab8fdf70f83119d6c2a`. 착수 직전 재계산한 지문 `9e42d5002702ac82b6ffb395fa0e7118b5e0f2021ed0bbea84f43e6e104d4609`은 11월 15일 전달 기준과 일치했다. 루트와 제품 폴더에는 Git 저장소가 없다. 확인 시각은 UTC로 기록했다.

## 1. 바뀐 클릭 경로

| 누가 | 실제 화면에서 하는 일 |
| --- | --- |
| 고객·방문자 | 상담사 목록 → 상담사 상세 → **후기에서 많이 선택한 스타일** → 스타일과 건수 선택 → 해당 상담사의 전체 모드/전체 고민/첫 페이지 → 다음 페이지 → 소개와 이전 목록으로 복귀. 상담사 등록 태그는 소개에서 따로 읽는다. |
| 고객·상담사 | 서비스 공지 또는 정책 → 검색·페이지 이동 → 제목 펼치기 → **문서 열기** → 공개 문서 주소로 재접속하거나 새로고침 → **목록으로**. 이전 검색어와 페이지를 다시 사용한다. 상담사는 고객과 같은 공개 경로를 사용한다. |
| 관리자 | 고객지원 콘텐츠 관리 → 기존 공지·정책 선택 → **게시 문서 보기 (새 창)**. 공개 상태의 문서에 현재 게시본 링크가 생긴다. 수정 중인 초안이나 비공개 문서의 내용을 이 링크로 제공하지 않는다. |
| 방문자·회원 | 고객센터 → **운영시간 보기** → 등록된 안내와 기준 시간대 확인 → 닫기 또는 Escape. 비어 있는 설정은 미등록으로, 조회 오류는 재조회할 수 있는 상태로 표시한다. |
| 전체 역할 | 공통 푸터가 글자 크기와 폭에 맞춰 열을 재배치한다. 768px·글자 200%에서 상호 3줄과 문의 7줄이 각각 1줄이 됐다. 기존 15개 서비스 링크와 사업자·정책 문구를 보존했다. |

## 2. 원본 요구와 구현

| 원본 ID | 이번 코드 | 재사용·남은 조건 |
| --- | --- | --- |
| CM-0052, CM-0068-02 | 공개 후기 전체의 태그 건수·상세 복귀 | 기존 태그 4개, v2 집계, 목록·강조 RPC. 16개 전체 체계 및 실제 PostgREST 검증은 남음. |
| CM-0021-02 | 공통 푸터의 열 배치·줄바꿈 | 기존 링크·업체 정보. 실제 외부 이동·정책 승인 및 전체 원본 수락은 별도. |
| CM-0112, CM-0113-01 | 공개 공지·정책의 직접 주소, 검색·페이지 복원, 관리자 게시본 보기 | 기존 게시 스냅샷·공개 권한 검사를 사용. 운영 문안 승인과 실제 Auth/API 검사 보류. |
| CM-0099 | 고객센터 운영시간 하단 패널과 초점 복귀 | 기존 관리자 설정/공개 읽기 RPC. 실제 운영시간 설정과 메인 DB 왕복 미검증. |

### 후기 한 건이 화면에 집계되는 경로

1. `src/routes/counselors.$tarotistId.tsx`가 현재 상담사 ID와 검증을 거칠 복귀 주소를 `CounselorReviewStyles`에 넘긴다. `src/components/counselor-review-styles.tsx`는 상담사별로 조회를 분리한다. `src/lib/use-community-load.ts`의 기존 응답 폐기와 다시 조회 기능을 사용한다.
2. `src/lib/review-library.functions.ts`의 새 GET `getCounselorReviewStylesFn`이 ID를 검증한다. 기존 공개 client와 `list_review_library_v2`를 호출한다. 상담사는 현재 ID, 모드는 all, 고민·스타일은 빈 값, 페이지는 1, 크기는 1이다. 브라우저로 보내는 값은 `{all, styles: {차분한, 직설적인, 공감하는, 구체적인}}`으로 한정한다. 서버가 집계 응답과 total을 대조한다.
3. `supabase/migrations/20261115010000_review_library_style_filter.sql`의 기존 v2 정의가 공개 조건을 적용한다. 등록된 상담사 활성 상태, 숨김·삭제 제외, 기존 예약 환경 필터를 적용하고 선택 스타일과 페이지 제한 이전에 집계한다. 한 후기가 여러 태그에 있는 경우 해당 태그마다 1건이다. 집계가 0인 상담사는 공개 프로필 RPC로 재확인해 비공개 전환과 실제 0건을 구별한다.
4. 화면은 1건 이상인 태그를 내림차순으로 표시한다. 동률은 기존 태그 순서로 같은 건수를 유지한다. 후기 없음·후기는 있으나 평가 없음·조회 오류 UI가 각각 있다. 태그 클릭은 `src/routes/reviews.tsx`의 기존 목록 조회를 사용한다. `src/lib/review-profile-return.ts`가 같은 상담사 상세로의 복귀만 허용한다. 복귀값은 엄격한 RPC 입력에서 제외한다. 기존 `getReviewHighlightsFn`의 5인자 RPC도 유지한다.

### 공개 문서와 지원시간

`src/routes/notices.tsx`와 `src/routes/policies.tsx`가 검증한 query/page/open을 `PublicDocumentLibrary`에 넘긴다. `PublicationDetail`은 기존 `getSupportDocumentFn` → `support_get_document` → `support_get_document_v2`로 현재 공개 게시본을 읽는다. 화면은 문서 ID와 종류도 확인한다. `SupportDocumentEditor`에서는 공개 문서에만 고객용 주소를 제공한다. 공개일·버전과 현재 본문은 저장된 게시 정보를 쓴다. 공식 게시 문구와 개별 미게시 자료의 공개 승인은 남아 있다.

`src/components/support-center.tsx`의 `SupportHome`이 `getSupportSettingsFn` → `support_public_settings`로 설정을 읽고 하단 대화상자에 표시한다. 관리자의 기존 `SupportSettingsEditor` → `saveSupportSettingsFn` → `support_save_settings`는 권한·revision 검사를 유지한다. `src/components/ui/sheet.tsx`는 이 화면이 지정한 닫기 이름을 지원한다.

## 3. 검사 근거

최종 동일 지문에서 Vitest **3602/3602 PASS**, 436/436개 파일, 중복 0, skip 0, todo 0. 누락 또는 추가 파일 여부 false. TypeScript PASS, ESLint PASS (오류 0, 경고 32), Vite build PASS. 전체 테스트 2026-11-29T05:28:21.202Z ~ 2026-11-29T05:39:04.659Z. 두 독립 Node 프로세스에 각각 격리 스레드 하나를 썼다. 각 프로세스 명령·종료값·실제 파일명과 검사 수를 [전체 파일 원장](evidence/counselor-style-2026-11-29/full-regression.json)에 기록했다. 외부 의존성 감사와 배포는 미실행이다.

Edge에 제품 라우트와 합성 데이터를 올려 상담사 → 스타일별 후기 5개 흐름을 확인했다. 동률, 두 번째 페이지와 새로고침, 늦은 응답, 오류 후 재시도를 포함한다. Edge에서 고객센터 운영시간 두 조건, 공지·정책 각 한 경로를 확인했다. 두 검사에서는 서버 응답을 모의했다. 푸터는 360/390/768/1365px와 글자 100/200%를 조합한 8개 화면에서 링크, 키보드, 가로 넘침과 하단 고정 메뉴를 검사했다. 푸터 전후 캡처 17장 중 5장, 후기 3장을 직접 열었다. 실물 단말과 사람의 보조기술 검사는 미실행이다.

선택 검사에서 후기·필터 96/96(여러 작업이 동시에 진행돼 시작·종료 지문 다름), 공개 문서·권한 25/25 및 13/13, 지원시간 포함 지원 흐름 16/16을 관찰했다. PGlite에서 실제 SQL을 실행한 건은 임시 DB 근거다. 초기 린트 종료값 1(서식 4건)과 변경 전 중단한 전체 검사, 전후 푸터 비교 도구의 첫 오류를 [진단 기록](evidence/counselor-style-2026-11-29/check-diagnostics.json)에 보존했다. 선택·재시도·이전 지문의 3582개 성공을 최종 수에 가산하지 않았다.

동결 후 푸터 8개 조건을 다시 실행해 모두 통과했다. 첫 번째 격리 브라우저 시작은 페이지 생성 전에 종료값 1이었고, 호스트의 제한된 loopback 시험은 종료값 0이었다. 최종 16장 중 문제가 있던 768px·200% 두 장을 직접 확인했다. [푸터 재현 전](evidence/counselor-style-2026-11-29/screens/footer-before-768.png) · [수정 후](evidence/counselor-style-2026-11-29/screens/footer-after-768.png) · [상담사 후기 화면](evidence/counselor-style-2026-11-29/screens/review-detail.png) · [운영시간 화면](evidence/counselor-style-2026-11-29/screens/support-hours.png)

**SQL에서 화면까지**. 임시 PGlite에 합성 후기 18개를 넣고 제품 서버 함수의 입력검사와 핸들러, 공개 v2 SQL, Edge의 제품 화면을 연결했다. 비공개 처리한 후기 1건과 다른 상담사 후기 1건을 제외해 전체 16건이었다. 차분한·공감하는 각 12건, 직설적인 2건, 구체적인 0건이었다. 두 동률 태그는 각각 10건과 2건으로 페이지가 나뉘었다. 최종 11회 SQL 조회에서 8개 목록 응답의 순서와 화면 본문을 모두 대조했다. 전송과 프로필·인증은 시험용 대체 구성이다. 첫 시도는 시험 선택자 대기 실패로 끝났고, 새 임시 DB로 다시 실행해 종료값 0을 받았다. [SQL과 화면 대조](evidence/counselor-style-2026-11-29/representative-pglite-browser.json)

## 4. SQL과 격리 환경

메인 Docker 설치 등록을 찾지 못했다. 기존 Desktop 정상 기동 1회 후 프로세스가 종료됐으며 시작 프로세스의 숫자 종료값은 미확인이다. 엔진 조회 종료값 1, WSL의 docker-desktop은 버전 2·Stopped였다. 실제 Auth 로그인·메인 DB/API 조회·신규 업무 쓰기·동일 업무 재시도·기존 실자료 재조회는 각각 0건이다. 쿠폰이 있는 A/B 계정 전환, 관리자 문의 상태·감사·stale revision, 후기 anon/auth 집계는 BLOCKED다.

소스는 Supabase 166개와 Drizzle 4개, 별도 검사 SQL 3개다. 이번 신규·변경·실제 적용 마이그레이션은 모두 0개다. 실제 메인 169개와 별도 pagination 141개는 마지막 기록이며 이번 실제 적용 수는 재확인하지 못했다.

## 5. 전체 범위

원본 216행·497요구·118그룹. 구현 176 / 부분 284 / 미구현 37, 그룹 52 / 58 / 8, 누적 원본 수락 PASS 5 / NOT_RUN 492. 선택한 6개 원본 ID는 모두 PARTIAL / NOT_RUN을 유지했다. 이번 신규 원본 전체 수락은 0이다. 기존 4개 태그의 표시·탐색을 구현했으며 원본 16개 사전과 전체 대표순위는 미완료다.

## 6. 이어갈 작업 · 7. 필요한 결정

1. **CM-0011 홈에서 운세 기록으로 진입.** `src/routes/index.tsx`의 `HomePage`에서 고객이 바로 `/fortune`으로 들어갈 경로가 없다. `src/routes/fortune.tsx`의 `Page`와 `src/components/fortune-records.tsx`의 `FortunePage/FortuneSession`은 기존 본인 입력 저장·재조회를 제공한다. 홈 출처를 검증해 로그인과 저장 후에도 같은 기록으로 돌아오고 홈으로 복귀하도록 연결한다. 고객이 저장하고 새로고침·재로그인해 자기 기록을 다시 여는 것이 로컬 정상 조건이다. 실제 운세 해석은 승인된 계산법·콘텐츠가 필요하다.
2. **기존 격리 환경 복구 후** DB identity 7701201586575544354와 실제 이력·파일 SHA를 먼저 확인한다. 소유한 기존 합성 계정으로 CM-0087-03 쿠폰함, CM-0111-03 관련 관리자 문의 경합·감사, 후기 v2 미적용 여부와 실제 공개 API를 순서대로 확인한다. 원래 환경과 자료가 확인될 때만 최소 업무 쓰기를 진행한다.
3. **필요한 승인.** 다른 물리 디스크 `F:\daon-docker-backup-20261129`에 정지 상태의 기존 두 VHDX를 복사하고 전체 해시·크기를 대조한 후, 같은 버전 Docker Desktop 4.97.0의 서명된 현재 사용자 설치기를 기존 데이터 경로로 한 번 실행하는 범위다. 원본 합계 16,982,736,896바이트, 확인 당시 F: 여유 611,283,132,416바이트. 현재 백업과 수리는 미실행이다. 기존 설정·원본 보존과 복구 실패 시 되돌림 절차는 [설치 복구 검토](DOCKER_RECOVERY_REVIEW_2026-11-29.md)에 있다.

## 8. 종료 상태

검사용 Edge와 로컬 서버는 종료했다. 운영 DB·실사용자·실계좌·실제 돈·PG TEST·웹훅·외부 AI·OAuth 활성화·메일/SMS·유료 호출·배포·공개 터널 변경은 0건이다. 기존 사진키를 보존했다. 복구·네이버 목적키 및 수신함/SMTP의 승인은 이전 상태다. 최초 가상계좌 발급 응답 유실 뒤 조회 secret=null 자동복구와 원래 음성의 특정 만료 처리 귀속은 여전히 미해결이다.

[실행 원장](evidence/counselor-style-summary-2026-11-29.json) · [화면 안내](CODEX_IMPLEMENTED_SCREEN_GUIDE.md) · [재개 지시](CODEX_RESUME_PROMPT.md)
