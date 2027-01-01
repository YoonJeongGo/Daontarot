# 2027년 1월 1일 대형 화면 12개 리팩터링

기준은 `e764ce894650b1625fdd18c5330c953bfdbe1920`이다. 기존 화면 경로와 한국어 문구, 계정별 권한, 예약·결제 규칙을 유지했다. 운영 DB 변경이나 배포 작업은 없다.

## 담당 기능을 찾는 방법

파일은 `source/src` 기준이다. 줄 수는 기존 진입 파일만 비교했다. 테스트와 자동 생성 파일을 제외한 전체 화면을 다시 확인했을 때, 가장 긴 파일은 기존 962줄의 `components/instant-consult.tsx`였다.

| 화면                                                     |  이전 | 이후 | 책임을 나눈 기준                                                                                                                       |
| -------------------------------------------------------- | ----: | ---: | -------------------------------------------------------------------------------------------------------------------------------------- |
| 관리자 `routes/admin.tsx`                                | 1,439 |  679 | 예약·입금 목록의 필터와 표를 공유한다. 조회 조건과 상태 표시는 `admin-booking-filters.ts`와 `admin-booking-format.ts`가 담당한다.      |
| 설정 오류 알림 `routes/admin.config-fallback-alerts.tsx` | 1,216 |  624 | 알림 조회·실시간 구독, 담당자 집계, 처리 시간과 목표 준수율 비교, 대시보드를 분리했다.                                                 |
| 예약 변경 `routes/booking-change.$bookingId.tsx`         | 1,431 |  872 | 달력 선택과 가능한 시간 조회를 `use-reschedule-calendar.ts`에 모았다. 변경 전후 요약과 이력은 `reschedule-booking-summary.tsx`에 있다. |
| 상담 예약 `routes/consult.tsx`                           | 1,331 |  819 | 날짜·시간 선택과 재확인은 `use-consult-schedule.ts`가 맡고 신청과 결제 이동은 화면에서 처리한다.                                       |
| 마이페이지 `routes/mypage.tsx`                           | 1,249 |  798 | 예약 목록·달력·상태 필터·상담방 이동을 `account-bookings-tab.tsx`에서 관리한다. 탭을 전환해도 선택을 유지한다.                         |
| 놀이터 `components/play-view.tsx`                        | 1,285 |  537 | 참여 세션, 개별 활동과 관리자용 콘텐츠 편집을 분리했다.                                                                                |
| 영상 `components/videos-view.tsx`                        | 1,022 |  509 | 선택지 진입과 관리자용 영상 편집·변경 이력을 분리했다. 놀이터와 기존 초안 보존 처리만 공유한다.                                        |
| 문의 채팅 `components/inquiry-chat.tsx`                  | 1,043 |  697 | 입력·전송·포커스 복원은 `use-inquiry-composer.ts`가 맡고 차단과 신고는 `inquiry-safety-controls.tsx`가 담당한다.                       |
| 커뮤니티 `components/community-forum.tsx`                | 1,258 |  257 | 목록과 상세·댓글, 글쓰기, 신고 관리가 각자 필요한 모듈을 불러온다.                                                                     |
| 전망·소원 `components/intent-community.tsx`              | 1,283 |  420 | 글 편집, 상세·댓글, 신고 관리, 공감·응원 요청을 분리했다.                                                                              |
| 고민 상담 `components/questions-view.tsx`                | 1,016 |  199 | 작성·수정 화면이 같은 편집기를 쓰고, 응답 집계는 상세 화면에 둔다. 신고 관리는 별도 경로가 맡는다.                                     |
| 질문 의뢰 `components/question-recruitment-view.tsx`     | 1,063 |  314 | 의뢰 생성과 공개 상세를 분리했다. 관리자 검토에서 상세를 쓸 때도 참여 동작은 비활성화한다.                                             |

## 실제로 달라진 내부 동작

- 한 탭에서 게시물을 바꾸면 기존에는 브라우저 창의 이벤트와 같은 탭의 다른 통신 채널이 모두 반응해 다른 목록이 두 번 조회될 수 있었다. 탭마다 `BroadcastChannel`을 하나만 사용하도록 고쳤다. 다른 탭은 계속 통지를 받고 마지막 구독이 끝나면 채널을 닫는다.
- 게시판·질문·소식이 계정 변경, 늦은 응답 무시, 새로고침 중 초안 보존을 공통으로 처리한다. 각 기능의 오류 안내와 표시할 수 있는 메시지 범위는 해당 기능에 남겼다.
- 관리자 전체 예약과 입금 보고는 서로 다른 검색 조건을 유지한다. 예를 들어 전체 예약에서는 검색창에 선생님 이름을 입력할 수 있다. 입금 보고에서 해당 선생님을 찾을 때는 선생님 필터를 쓴다.

## 린트와 구조 검사

이전의 14건은 관리자 알림 화면에서 발생한 React Fast Refresh 경고였다. 전체 검사에서는 버튼·토글 스타일, 로그인 컨텍스트와 공급자, 조회 캐시, 라우터 오류 화면 등의 11건도 확인했다. 컴포넌트와 다른 곳에서 사용하는 일반 코드를 분리하고 내부에서만 쓰는 함수의 불필요한 내보내기를 정리했다. ESLint 구성, 규칙 강도와 검사 제외 목록은 그대로다.

- ESLint로 1,223개 파일을 검사했다. 변경 전 25건이던 경고는 모두 해소됐고 오류도 0건이다.
- TypeScript 검사와 변경 파일 Prettier 검사, Git 공백 검사를 통과했다.
- `check-architecture.mjs`로 운영 TypeScript 모듈 635개와 정적 의존 관계 2,274개를 검사했다. 순환 경로, 화면 계층의 예약 테이블 직접 호출, 미해결 내부 참조가 모두 0건이다. 동적 가져오기는 정적 순환 집계에서 제외한다.
- 구조 검사 도구 자체의 회귀 테스트 4건도 통과했다.

## 검증 결과

직전 1,500건 검사에 사용한 소스와 기준 커밋의 빌드·검사 입력 1,410개가 동일함을 확인했다. 변경 후 별도의 스냅샷을 빌드하고 같은 시나리오 ID로 결과를 비교했다.

| 고유 시나리오                 |        이전 |        이후 |
| ----------------------------- | ----------: | ----------: |
| 격리 DB의 예약·상담·취소·환불 |     600/600 |     600/600 |
| 선생님 화면                   |     300/300 |     300/300 |
| 문의 채팅                     |     300/300 |     300/300 |
| 브라우저 6개 너비별 50건      |     300/300 |     300/300 |
| 합계                          | 1,500/1,500 | 1,500/1,500 |

- `paired.json`, `teacher.json`, `inquiry.json`, `browser.json` 네 결과 파일이 바이트 단위로 일치했다. 양측 계정을 연결한 `dual.json`의 9개 동작도 일치했다.
- 고객과 선생님이 입금 대조 후 입장해 메시지를 한 번씩 주고받고 종료하는 흐름과 웹앱의 홈 바로가기·오프라인 복구를 확인했다.
- Chromium에서 320px와 1,440px로 30개 경로씩 총 60건, 키보드 메뉴 2건을 통과했다. 11개 화면의 JSX 문구와 주요 고정 속성은 추출한 하위 컴포넌트를 합쳐 대조했다. 관리자는 필터·표의 반복 마크업을 통합해 두 표의 표시와 버튼 대상, 검색 및 시간 경계를 따로 검사했다.
- 관련 Vitest 186개 파일 1,287건과 별도로 실행한 관리자 예약 표 4건이 모두 통과했다. 문의 시나리오 300건이 앞선 검사와 겹쳐서 두 검사 건수는 합산하지 않았다. 일부 모의 화면 검사에서는 라우터 설정과 비동기 상태 갱신에 관한 React 경고가 출력됐다.
- 브라우저 검사는 합성 계정과 테스트용 DB를 사용한다. 모든 상태의 픽셀 일치, 실제 기기·네이티브 앱, 운영 DB, 실제 은행 거래나 동시 접속 1,500명의 부하 검증은 포함하지 않는다.

## 다시 검사하기

`source` 디렉터리에서 잠금 파일에 맞는 개발 의존성을 설치한다. 시스템 Chromium을 사용할 때는 `CHROMIUM_PATH`를 해당 실행 파일로 지정한다. 브라우저 검사와 무거운 DB 검사를 차례로 실행한다.

```sh
node scripts/check-architecture.mjs
node --test scripts/check-architecture.test.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/eslint/bin/eslint.js . --max-warnings=0
node scripts/qa/run.mjs
node scripts/qa/run.mjs --ui-only
node node_modules/vitest/vitest.mjs run \
  src/routes/admin. src/routes/booking-change \
  src/routes/consult src/routes/mypage \
  src/routes/checkout src/components/inquiry- \
  src/components/play- src/components/videos- \
  src/components/question src/components/community-forum \
  src/components/intent- src/components/prediction- \
  src/components/period-comparison src/components/support-faq \
  src/components/support-flow src/components/counselor-news \
  src/lib/unpaid-aging src/lib/community-reads \
  src/lib/use-community-load src/lib/use-forum-load \
  src/lib/query-client src/lib/auth. \
  src/lib/intents src/lib/questions \
  src/lib/forum src/lib/booking-policy \
  src/lib/customer-reschedule src/server/config-fallback \
  src/server/cleanup-alert-log-store src/test/db/booking-boundaries-jobs \
  src/test/db/booking-policy-db src/test/db/booking-integrity \
  src/test/db/reference-community src/test/db/reference-forum \
  src/test/db/reference-intents src/test/db/reference-play \
  src/test/db/reference-video src/test/db/reference-question \
  src/test/db/question-recruitment src/test/db/question-workflows \
  --maxWorkers=4 --testTimeout=45000 --hookTimeout=60000
node node_modules/vitest/vitest.mjs run src/components/admin-booking-table.test.tsx --maxWorkers=1
```

권한이 필요한 요청은 기존처럼 로그인한 사용자의 권한으로 실행하고 데이터베이스 함수에서 접근 자격을 확인한다. 격리 DB 회귀 테스트가 `scripts/verify-admin-rpc-permissions.sql`을 실행하고 임시 역할과 예약 상태가 원상 복구됐는지 확인한다.
