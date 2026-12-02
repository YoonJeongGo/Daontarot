# 공식 격리 환경의 실제 이용 검사

이 디렉터리는 개인 `.local` 경로에 의존하지 않는 검사 논리다. 실제 환경 설정·비밀번호·키·브라우저 세션은 포함하지 않는다. 다른 PC에서의 실행은 아직 **NOT_RUN**이며, 파일이 존재한다는 이유로 이식 검증이 끝난 것은 아니다.

`isolated-harness.mjs`는 별도로 준비된 공식 Supabase Compose, 앱, 합성 계정만 사용한다. 설치·컨테이너 기동·마이그레이션 적용·운영 배포를 수행하지 않는다. 호출자는 다음 환경을 먼저 준비해야 한다.

- 공식 Compose 서비스 10개가 healthy이며 DB/API/관리 화면의 공개 바인딩이 모두 `127.0.0.1`일 것.
- 실제 DB 컨테이너 ID, PostgreSQL system identifier, 적용 SQL 원장을 확인해 둔 전용 테스트 대상일 것.
- 실제 Auth 계정 6개: `customer_a`, `customer_b`, `assigned_counselor`, `unrelated_counselor`, `admin`, `ops_viewer`. 이메일은 합성 `.invalid` 도메인이어야 하며 계정 ID와 fixture 원장의 ID가 같아야 한다.
- 앱이 이 대상의 공개 키만 사용해 loopback에서 실행되고, 승인된 실행 관리자가 heartbeat와 `OWNED_PID_LOOPBACK_ONLY` 상태를 기록할 것.

`config.example.json`을 **source 밖의 비공개 폴더**에 복사해 실제 경로를 입력한다. 예제의 문자열은 실행 가능한 자격증명이 아니다. `targetFile`은 기존 승인 대상의 JSON이며 `runtimeKind`, `projectId`, `host`, `port`, `apiUrl`, `appOrigin`, `containerId`, `containerName`, `expectedSystemIdentifier`, `passwordFile` 및 격리 확인 플래그를 가진다. `accountsFile`은 `projectId`, `supabaseUrl`, `syntheticSeedOnly`, `publishableKey`, 각 역할의 `userId/email/password`를 가진 비공개 파일이다. `fixtureFile`은 같은 `projectId`, `syntheticSeedOnly`, 역할별 `userId`, 담당/무관 상담사 ID를 기록한다.

Docker CLI와 Chromium 실행 파일, 로컬 Docker socket, 결과 저장 위치도 외부 설정으로 받는다. 네트워크 Docker API, remote URL, source 내부 비밀 설정/결과 파일은 거부한다. 실제 키나 계정 값을 명령행 또는 채팅으로 전달하지 않는다.

`targetFile`의 `composeConfigProofFile`과 `composeConfigProofSha256`은 비공개 Compose 구성 증거 파일과 SHA-256이다. 설정이 승인 후 바뀌었거나 실제 컨테이너/DB 식별자·SQL 해시가 다르면 실행을 중단한다.

`launch-local-app.mjs`는 같은 외부 설정을 사용하는 Windows용 소유 프로세스 관리자다. 기본 `plan`은 기동하지 않는다. `check-inputs`는 설정만 확인하고, `start`가 실제 10개 컨테이너의 건강 상태/고정 DB ID/loopback 포트를 다시 확인한 뒤 앱을 실행한다. `appLifecycleFile`의 부모 디렉터리는 먼저 준비해야 하며 상태·제어 원장·비공개 로그는 그곳에 기록한다. `stop`은 해당 실행의 비밀 nonce와 최근 heartbeat가 맞을 때 소유 프로세스에만 종료 신호를 보낸다. 다른 PID나 컨테이너를 종료하지 않는다.

```powershell
node scripts/e2e/launch-local-app.mjs check-inputs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/launch-local-app.mjs start --config "D:\private-test-config\normal-use.local.json"
# 별도 터미널에서 같은 설정으로 상태 확인/소유 프로세스 종료
node scripts/e2e/launch-local-app.mjs status --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/launch-local-app.mjs stop --config "D:\private-test-config\normal-use.local.json"
```

사진 검증 키는 별도 범위가 승인된 경우에만 `mediaApproval: true`와 외부 `mediaKeyFile`로 추가한다. 키 파일은 `schemaVersion: 1`, 같은 `projectId/apiUrl`, `syntheticOnly: true`, `scope: "local-media-attestation"`, 64자리 소문자 16진수 `keyHex`를 가져야 한다. 이 값은 서버 전용 `DAON_MEDIA_ATTESTATION_KEY`에만 전달하며 `VITE_` 변수·보고서·명령행에 넣지 않는다. 상속 환경은 최소 시스템 이름만 허용하고 외부 Supabase/PG/서비스 키는 상속하지 않는다. `local-fetch-guard.mjs`는 정확한 앱/API loopback 원점과 리디렉션 차단을 적용한다. raw socket을 차단하는 방화벽이라고 해석하면 안 된다.

상담 기록 검사는 새 예약 한 건만 소유한다. `noteFixtureFile`을 비공개 `outputDirectory` 아래의 아직 존재하지 않는 파일 경로로 지정한 뒤 `prepare-note-fixture.mjs`를 한 번 실행한다. 해당 도구는 실제 예약 가능 시간 API로 당일의 다음 30분 슬롯을 찾아, 현재 DB 제약을 그대로 적용해 **신규 합성 확정 예약**만 준비한다. 과거 시간이나 기존 예약은 바꾸지 않는다. 같은 receipt가 있으면 덮어쓰거나 재생성하지 않는다. 당일 가능한 슬롯이 없으면 그 조건을 해결한 뒤 새 검증을 진행해야 한다.

```powershell
node --test scripts/e2e/isolated-harness.test.mjs
node scripts/e2e/prepare-note-fixture.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/consultation-note-flows.mjs --config "D:\private-test-config\normal-use.local.json"
# receipt에 적힌 실제 ends_at 이후에 실행한다. 아직 종료 전이면 BLOCKED다.
node scripts/e2e/consultation-note-flows.mjs --config "D:\private-test-config\normal-use.local.json" --complete
node scripts/e2e/normal-use-flows.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/run-local-flows.mjs --suite news-attachments --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/run-local-flows.mjs --suite ai-conversations --config "D:\private-test-config\normal-use.local.json"
```

통합 실행기의 `--suite`는 `normal-use`, `notes`, `notes-complete`, `intents`, `qna-search`, `news-attachments`, `ai-conversations`를 지원한다. 뉴스 첨부는 SQL 128 이후의 실제 사진 처리 설정이 필요하며 새 합성 소식 1건과 사진 최대 3개를 사용한다. 중단된 실행은 외부 `newsMediaResumeReceiptFile`로 같은 소식·사진을 재사용하고, 마지막 삭제만 남았으면 `newsMediaRecoveryPhase: "delete"`를 지정한다. 신고 한도가 부족한 검사는 BLOCKED로 남기며 다른 계정으로 대신하지 않는다. AI 검사는 SQL 130 이후 비활성 제공자 상태에서 비공개 빈 대화방 1건의 저장·재로그인·권한·삭제만 검사한다. 실제 AI 답변 검사가 아니며 외부 모델 호출이나 가짜 답변을 만들지 않는다. 재사용할 대화방은 외부 `aiRoomResumeReceiptFile`로 지정한다.

실제 검사는 같은 합성 계정의 전역 로그아웃 간섭을 피하도록 **순차 실행**한다. 각 사업 API 호출·보호 화면·Realtime 연결 전에 `/auth/v1/user`의 ID를 재검사한다. 인증된 사업 요청의 HTTP 401은 권한 차단 성공으로 인정하지 않는다. 허용 역할의 양성 성공과 비참여자의 음성 결과를 함께 기록한다.

결과 JSON은 검사 이름·시각·소스 지문·횟수·안전한 오류 코드만 공개 검토용으로 남긴다. 자세한 원문 오류/화면 상태 로그는 `.local-secret.log`로 외부 비공개 결과 폴더에만 보관한다. PNG는 합성 화면만 캡처하며 자동 캡처와 육안 검수 여부를 별도 기록한다. 새 합성 예약/메시지/기록은 실행 ID로 식별한다. 기존 보존 fixture와 이전 실패 기록은 삭제하지 않는다.

본 검사에서 합성 `confirmed` 예약을 준비하는 것은 결제·입금 성공이 아니다. 실제 결제사 호출·송금·외부 발송·실사용자 기록·공개 터널은 사용하지 않는다. 문의 한도와 기록 개수 제한을 먼저 읽고 필요한 신규 쓰기 수를 기록한다. 뉴스 신고/Q&A 생성 제한을 우회하기 위해 계정을 바꾸거나 기록·시각을 조작하지 않는다.

`consultation-note-flows.mjs`는 실제 UI에서 두 역할의 질문/요약을 저장한 뒤, 비공개 원장과 저장 내용이 일치할 때만 다음 실행에서 재사용한다. 신규 저장한 실행과 이전 저장을 읽은 실행은 결과의 `contentWrittenThisRun`으로 구분한다. 완료 검사는 DB의 실제 현재 시간이 종료 시각을 지난 경우에만 담당 상담사의 Auth 세션으로 실제 완료 RPC를 호출한다. 시간 변경·트리거 해제·검증 우회는 하지 않는다. `normal-use-flows.mjs`의 기존 자료 보존 비교에서 제외하는 것은 이 receipt와 일치하는 신규 소유 예약/노트뿐이다.

카카오 프로필 회귀는 `node scripts/e2e/kakao-profile-flows.mjs --config "절대 비공개 설정 경로"`로 별도 실행한다. 실제 callback 소스를 컴파일하며, 카카오 토큰/사용자 정보 두 HTTP 응답만 합성 자료로 대체한다. Supabase Auth 계정 생성·state RPC·프로필 REST·magic link 발급/검증과 사진 업로드는 같은 공식 로컬 환경에서 실제 실행한다. 이는 **외부 카카오 OAuth 성공 증거가 아니다**. 대상 파일의 서버 전용 `serviceRoleKeyFile`은 해당 OAuth bootstrap client에만 사용하고 앱이나 브라우저에 전달하지 않는다.

이 검사는 새 합성 카카오 계정을 최대 한 건만 소유한다. 외부 `kakaoProfileReceiptFile`을 지정하거나 결과 폴더의 `kakao-profile-owned-fixture.json`을 재사용하며, 실패 후 다른 계정을 만들지 않는다. 첫 로그인 후 직접 사진 업로드와 제공자 사진 변경/동일/없음/잘못된 URL 재로그인, 실제 사용자 조회와 callback UPDATE 사이의 정상 사진 업로드를 검사한다. 이전 프로필·Auth 사용자 정보·미디어 보호 함수·Storage 정책의 보존을 비교한다. 기존 외부 사진 fixture는 보호 장치를 우회해 만들지 않으며 해당 분기의 실제 검사는 별도로 NOT_RUN을 남긴다. 키·세션·magic link는 출력하거나 소스에 저장하지 않는다.

## 2026-10-29 추가 실제 흐름

기존 6개 합성 Auth와 승인된 격리 설정을 재사용하며 순서대로 실행한다. 설정 경로는 실제 절대 비공개 경로로 바꾼다. SQL134까지 확인하며 기존 정책·쿠폰·영상·기록 상태 파일을 삭제하지 않는다.

```powershell
node scripts/e2e/inquiry-usability-flows.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/community-display-flows.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/videos-flows.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/benefits-flows.mjs "D:\private-test-config\normal-use.local.json"
node scripts/e2e/benefit-gifts-flows.mjs "D:\private-test-config\normal-use.local.json"
node scripts/e2e/fortune-flows.mjs --config "D:\private-test-config\normal-use.local.json"
node scripts/e2e/navigation-return-flows.mjs --config "D:\private-test-config\normal-use.local.json"
```

혜택은 명시 허용 합성 참가자·버전 시험정책만 사용하고 실제 지갑 값을 직접 수정하지 않는다. 영상은 직접 만든 무음 자산 하나를 소유·재사용하며 마지막 비공개로 보존한다. 운세/궁합은 계산 성공이 아니라 입력 저장/삭제 검사다. 이미 완료한 최초 쓰기 단계는 receipt의 원래 runId/지문과 resumed로 구분하며 동일 요청으로 무한 재생성하지 않는다. HTTP401/429는 권한 거부 증거로 인정하지 않는다.

## 문의·비결제 업무 추가 실행

현재 PC의 승인된 비공개 설정은 `D:/daon-handoff-source-2026-10-17/.local/inbox-20261029/actual-use.local.json`이다. 다른 PC에는 이 파일이 없고 실제 환경 신원과 비밀 설정을 별도 준비해야 한다. 실제 Auth 계정을 공유하므로 아래 검사는 병렬 실행하지 않는다. SQL141까지 원장/해시를 확인하고 이미 적용된 SQL을 다시 적용하지 않는다.

```powershell
$daonActualConfig = "D:/daon-handoff-source-2026-10-17/.local/inbox-20261029/actual-use.local.json"
node scripts/e2e/inquiry-inbox-flows.mjs --config $daonActualConfig
node scripts/e2e/inquiry-inbox-events-flows.mjs --config $daonActualConfig
node scripts/e2e/inquiry-purpose-flows.mjs --config $daonActualConfig
node scripts/e2e/counselor-subscription-flows.mjs --config $daonActualConfig
node scripts/e2e/question-workflow-flows.mjs $daonActualConfig
node scripts/e2e/settlement-statement-flows.mjs --config $daonActualConfig
node scripts/e2e/audio-note-flows.mjs --config $daonActualConfig
```

미래 예약 슬롯·대상·참여 허용·동의 등 선행 조건을 먼저 검토한다. 위 명령은 무조건 fresh all-PASS를 보장하지 않는다. 문의 생성 한도나 종료된 상태는 유지한다. 음성 철회/삭제 뒤 재실행은 tombstone을 복원하지 않으며 정상 재생 단계는 BLOCKED로 남을 수 있다. 별도 실행에서 재사용한 읽기/동일 요청은 최초 쓰기나 새로운 경합으로 보고하지 않는다. 구독 cron은 실제 서버 시간이 지나야 하며 임의 시각/직접 dispatcher로 대신하지 않는다.

게시 상태에서 서로 다른 자동 실행의 중복 방지를 확인하는 보충 검사는 `node scripts/e2e/counselor-subscription-dedupe-flows.mjs --config $daonActualConfig`다. 기존 소유 프로필과 원래 시험 상태를 검증한 뒤 별도 소유 flash_trial 1개만 만들며, 완료 후 재조회는 최초 발송으로 세지 않는다.
