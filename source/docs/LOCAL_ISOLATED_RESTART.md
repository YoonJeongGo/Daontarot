# 2026-11-30 다온신타로 로컬 구현과 검증

호스트 Docker Linux 엔진 조회 종료 1, loopback 55431·55432·55433 연결 거절. 공식 Auth 로그인 0, 공식 PostgREST 요청 0, 메인 SQL 적용 0, 메인 업무 쓰기 0. 소스 SQL Supabase 176 + Drizzle 4 = 180개. 별도 검증 SQL 3개. 메인 169·pagination 141은 과거 확인값이며 이번 적용 이력은 읽지 못했다.

별도 승인 대기 범위는 정지한 두 Docker VHDX의 F: 백업과 SHA-256 대조, 이후 서명 검증한 기존 Docker Desktop 4.97.0 동일 버전 사용자 설치 복구다. 승인 후 메인 Compose local-daon-compose-20261027, 기존 DB identity 7701201586575544354, 서비스 10개·loopback·이력/기존 SQL 해시를 먼저 확인한다. 20261115010000_review_library_style_filter.sql, 20261129010000_benefit_point_history.sql 및 이번 추가 파일에서 실제 미적용분만 확인한다. 별도 pagination은 분리한다.

결제·환불·PG TEST·외부 웹훅, OAuth 활성화·외부 AI·메일/SMS, 유료 호출·배포·공개 터널 0건. 최초 발급 응답 유실 후 조회 secret=null 자동 복구는 미해결. 원음 개별 만료의 직접 귀속과 받은 파일 회수도 미입증. 24시간 환불 문구와 처리 기준의 운영 승인도 남는다.

---

## 이전 체크포인트 기록

# 격리 환경 재개 · 2026-11-30 · 내 후기와 문의방 예약 취소

기존 메인 Docker Linux 엔진 연결은 종료값 1이었다. WSL2 docker-desktop은 정지 상태이고 loopback 55431·55432·55433의 연결이 모두 거절됐다. 이번 공식 Auth 로그인·PostgREST 조회·메인 업무 쓰기·메인 SQL 적용은 각각 0이다. 기존 메인을 복구할 때 필요한 최소 별도 승인 범위는 정지한 D:의 두 Docker VHDX를 별도 물리 디스크 F:에 백업하고 원본·사본 크기와 전체 SHA-256을 대조한 뒤, 서명이 유효한 기존 Docker Desktop 4.97.0 설치물로 같은 버전의 사용자 설치를 한 번 복구하는 것이다. D: 데이터와 별도 pagination 환경을 보존한다. 설치 등록 변경, 백업, 재설치는 이번에 실행하지 않았다. [상세 복구 절차](DOCKER_RECOVERY_REVIEW_2026-11-29.md)

소스 마이그레이션은 Supabase 167개 + Drizzle 4개다. 별도 검증 SQL 3개는 제외했다. 메인 169개·pagination 141개는 마지막 확인 기록이다. 복구 후 기존 DB identity 7701201586575544354와 이력·파일 해시를 대조하고 20261115010000_review_library_style_filter.sql, 20261129010000_benefit_point_history.sql을 순서대로 확인해 미적용분만 적용한다.

공식 환경에서 재개할 검사는 쿠폰함의 본인 자료·빈 지갑·계정 전환, 관리자 문의 상태·감사 기록·오래된 수정 거부, 공개 후기 스타일·대표 스타일·건수, 홈 운세 저장·재로그인·삭제, 포인트 잔액·페이지·계정 전환, 내 후기 페이지 복귀, 문의방의 본인 예약 취소, 공개 문서·운영시간 조회다. 시험 계정에 필요한 기존 자료가 없으면 해당 양성 조건을 미실행으로 기록한다.

---

## 이전 체크포인트 원문

# 격리 환경 재개 · 2026-11-29

**내 후기·선물함 차수, 22:04 KST.** Docker Linux 엔진과 기존 Compose 라벨의 컨테이너 조회가 각각 종료값 1이었다. 설치 등록 키와 세 loopback 수신기는 확인되지 않았다. 백업 및 복구 절차는 [현재 확인한 대상과 승인 범위](DOCKER_RECOVERY_REVIEW_2026-11-29.md)를 따른다.

기존 10개 서비스와 DB identity 및 실제 파일별 적용 SHA가 확인된 뒤 아래 순서로 후기 스타일·포인트 조회 SQL의 적용 여부를 먼저 확인한다. 쿠폰함·관리자 문의·공개 후기·운세·포인트를 확인한 다음, 실제 소유 계정에서 내 후기의 필터·페이지 복귀와 삭제 후 페이지 이동, 선물함의 송수신 탭·수령 쿠폰을 검증한다. 기존 양성 자료 재조회와 새 쓰기를 따로 기록한다. 사용할 자료가 없으면 해당 조건만 미실행으로 남긴다.

**20:03 KST 재확인.** 기존 Desktop을 한 번 실행한 뒤에도 Linux 엔진과 기존 Compose 목록 조회가 종료값 1이었다. 설치 등록 키 오류를 기록한 이번 런처를 정상 닫기 요청으로 종료했고 세 포트에 수신기는 없었다. 두 VHDX를 동시에 읽기 전용으로 독점 열어 크기를 재확인했다. 백업·복구 승인은 대기 중이다. [재확인과 복구 범위](DOCKER_RECOVERY_REVIEW_2026-11-29.md)

엔진 복구 뒤 기존 메인 identity와 실제 적용 파일별 SHA부터 확인한다. 이 차수의 소스는 마이그레이션 171개다. 이전 메인 169개가 그대로일 때 후기 스타일 SQL 다음은 `supabase/migrations/20261129010000_benefit_point_history.sql`이다. 선행 혜택 원장·공개 설정·소유 권한 계약을 확인한 뒤 미적용분만 격리 메인에 차례로 적용한다. 쿠폰함 → 관리자 문의 → 후기 스타일 → 운세 기록과 공개 안내 → 포인트 전용 내역 순서로 소유 세션을 순차 검사한다. 이전 단계가 조회 실패인 경우 데이터 없음으로 기록하지 않는다. 별도 pagination은 마지막 기록 141개다.

호스트에서 `docker-desktop`은 WSL 2, Stopped로 조회됐다. 로컬 Linux 엔진 연결은 종료값 1이었다. 기존 Desktop 실행은 설치 등록 키를 찾을 수 없어 종료됐다. 메인 DB identity·적용 이력·Auth·Storage는 현재 BLOCKED다. 백업과 설치 복구의 대상 파일, 승인 범위, 공식 문서와 실패 시 복구 순서는 [Docker 복구 검토서](DOCKER_RECOVERY_REVIEW_2026-11-29.md)에 있다.

재개 순서는 기존 엔진 → 메인 컨테이너 10개·loopback·DB 식별자 → 실제 SQL 이력 → 소유 합성 계정의 쿠폰함 → 관리자 문의 상태 → 미적용 확인 후 후기 SQL과 실제 공개 조회다. 이미 대표 스타일 및 푸터의 로컬 구현·선택 검사가 진행됐다. 아래 11월 15일의 “다음 독립 로컬 구현”은 당시의 계획이다. 새 SQL 적용은 이번 0건이며 별도 pagination 환경의 기록은 SQL141이다.

## 2026-11-15 기록 원문

# 격리 환경 재개 — 후기 스타일 체크포인트

기준 2026-11-15T11:13:57.452Z UTC. 작업 루트 D:/daon-handoff-source-2026-10-17, 제품 루트 source. 현재 실행 소스 지문 9e42d5002702ac82b6ffb395fa0e7118b5e0f2021ed0bbea84f43e6e104d4609. 시작 직접 재계산 지문 961b99b6976547e468275ab0ef1ec7e7c3de2578aeed162d6846f9599d19324b는 마지막 전달본과 일치했다. Git 없음; commit/branch를 생성하거나 추정하지 않았다.

현재 Docker Desktop 4.97.0.244584 실행 파일과 CLI 29.9.2는 있으나, SOFTWARE\Docker Inc.\Docker Desktop 설치 등록 키가 HKCU/HKLM의 32/64비트 보기에서 확인되지 않는다. 정상 실행 1회는 같은 키를 찾지 못해 종료값 1로 끝났다. desktop-linux의 Linux 엔진 pipe가 없고 WSL docker-desktop은 Stopped다. 기존 docker_data.vhdx(16,882,073,600 bytes)와 ext4.vhdx(100,663,296 bytes)는 존재하지만 내용·DB 건강성은 확인하지 못했다. 실제 컨테이너·볼륨·SQL 이력·DB/Auth/API/Storage는 BLOCKED다. 버전 출력·WSL 목록·디스크 존재를 통합 성공으로 집계하지 않는다.

정상 Desktop 실행은 이번 1회 실패했다. 반복 실행·설치 복구·레지스트리 수정·WSL unregister·reset·prune·볼륨 삭제·자동 재부팅을 수행하지 않았다.

1. 환경 복구에 필요한 최소 조치는 기존 per-user Docker Desktop 설치 등록 복구다. 이 차수 지시 2절은 재설치·업데이트·레지스트리 수정을 자동 승인하지 않았으므로 실행하지 않았다. 수동 레지스트리 값을 추측해 만들지 않는다. 공식 지원 복구 방식을 확정하고 완전히 정지한 기존 사용자 지정 VHDX의 별도 백업·용량 검증을 준비한 뒤 해당 복구 조치만 별도 승인받는다. 백업·수리·재설치는 아직 실행하지 않았다. per-user 설치이므로 관리자 필요를 미리 단정하지 않는다.
2. 정상 Linux 엔진 복구 후 기존 local-daon-compose-20261027/loopback55431·55432·55433 및 DB 식별자·169개 해시를 읽기 확인한다. 쿠폰함 CM-0087-03 실제 Auth A/B 본인 조회·새로고침·재로그인·계정 전환부터 검사한다. 양성 기존 쿠폰이 없으면 빈 성공으로 대체하지 않는다. 기존 관리자 문의의 현재 revision과 소유 합성 대상 최소 변경 계획을 확인한 뒤 명시 상태 변경·감사·오래된 revision 거부를 검사한다. 같은 관리자 두 세션과 다른 관리자 두 명을 분리한다. 그 다음 새 SQL을 미적용 확인 후 적용하고 anon/auth PostgREST와 실제 /reviews 목록·건수·복귀를 검사한다.
3. 다음 독립 로컬 구현은 CM-0052 상담사 상세의 후기 기반 대표 스타일이다. src/routes/counselors.$tarotistId.tsx의 현재 profile.styleTags(등록된 상담 스타일)와 고객 후기 평가를 구분한다. src/lib/review-library.functions.ts와 별도 표시 컴포넌트에 기존 공개 4태그 건수를 해당 상담사/all모드/전체고민 범위로 연결할 수 있다. 0건·복수 태그·동률·비공개 제외·조건 복귀와 직접 스크린 검사를 수락 조건으로 한다. 등록 태그를 고객 평가로 재사용하지 않으며 16개 사전·전체 대표순위 수락은 별도다. 기존 footer의 768px/200% 과도한 줄바꿈은 시각 검토 잔여로 보존한다.

기존 migration169개(Supabase165+Drizzle4)의 SHA를 마지막 검증 manifest와 대조해 변경·누락0. 새 SQL 20261115010000_review_library_style_filter.sql을 append로 작성해 현재 소스170개(166+4), 별도 검증 SQL3개 제외. 이번 실제 SQL 적용0. 메인169 적용은 과거 기록이며 현재 재확인하지 못했다. pagination141 환경·기존 계정·쿠폰·문의·사진키·원장·예약·후기 변경0. package.json/bun.lock 보존.

새 SQL 20261115010000_review_library_style_filter.sql 적용 전 실제169개 이력·해시와 v2 미존재를 확인한다. 기존169 baseline 확인 helper를170으로 임의 바꿔 과거 증거를 덮지 않는다. append 적용 성공 후 새 해시·owner·ACL·PostgREST schema 조회 결과를 새 영수증에 기록한다. 기존 함수/자료는 삭제하지 않는다. 실제 쿠폰/문의 검사는169 baseline 확인 뒤 먼저 가능하며 후기 v2 검사는170 적용 이후다.

[이번 실행 근거](evidence/review-style-summary-2026-11-15.json) · [이전 브리핑 보존본](archive/pre-review-style-2026-11-15/docs/CODEX_BRIEFING_FOR_CHATGPT.md)

---
다음 기존 재기동 명령은 엔진 복구 뒤 사용할 보존 자료다. 이번에 실행했다고 집계하지 않는다.

# 격리 환경 재개

기준 2026-11-15T08:54:04.821759+00:00 UTC. 현재 실행 소스 지문 961b99b6976547e468275ab0ef1ec7e7c3de2578aeed162d6846f9599d19324b. 기준 전달본 지문 9de6fe686518da140922d0b26f696ac2e79578fd27cc2b9ccf8a1bc79f5a7485.

기존 Docker Desktop은 SOFTWARE\Docker Inc.\Docker Desktop 등록 정보를 찾지 못해 종료됐다. 현재 엔진과 메인 DB·Auth에 연결할 수 없어 실제 Auth 로그인 0회, 실제 DB/API/UI 수락은 BLOCKED다. WSL 상태의 docker-desktop/version2 보고만으로 Linux 엔진 성공을 판정하지 않았다. 실제 현재 쿠폰·잔액·정책·원장 상태와 자동 처리의 부수효과는 확인하지 못했다.

기존 메인은 local-daon-compose-20261027, loopback 55431·55432·55433, 적용 이력 기준 SQL169다. 별도 pagination의 기준은 SQL141이다.

Docker 설치 등록 정보 복구 후 Linux 엔진, 기존 DB 식별자와 SQL169 해시, 서비스 건강 상태, 소유 앱 PID·heartbeat·listener를 확인한다. 이 확인을 마친 뒤 실제 Auth 수락을 재개한다.

다음 명령은 Docker Linux 엔진 복구 후 기존 PC의 PowerShell에서 실행한다. 현재 실행한 명령으로 집계하지 않는다. 설치 복구 작업은 이번 차수에 실행하지 않았다.

작업 폴더: `D:\daon-handoff-source-2026-10-17`

```powershell
& 'C:\Program Files\WSL\wsl.exe' --status
& (Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\resources\bin\docker.exe') --host npipe:////./pipe/dockerDesktopLinuxEngine info --format '{{.OSType}}'
node .local/coupon-wallet-20261115/restart-existing.mjs
node .local/coupon-wallet-20261115/check-runtime-final.mjs
node source/scripts/e2e/launch-local-app.mjs check-inputs --config D:/daon-handoff-source-2026-10-17/.local/coupon-wallet-20261115/main-app.local.json
node source/scripts/e2e/launch-local-app.mjs start --config D:/daon-handoff-source-2026-10-17/.local/coupon-wallet-20261115/main-app.local.json
node source/scripts/e2e/launch-local-app.mjs status --config D:/daon-handoff-source-2026-10-17/.local/coupon-wallet-20261115/main-app.local.json
```

각 단계 성공을 확인한 뒤 다음 명령을 실행한다. WSL --status alone is not actual execution proof. Require Docker info OSType=linux and successful existing Linux container inspection.

restart-existing.mjs may start only the existing verified main ten containers after pinned DB ID and loopback port validation; it creates no containers and does not touch pagination.

check-runtime-final.mjs checks every main container healthy, loopback ports, pinned DB system identifier and all 169 applied SQL hashes using one read-only transaction. It writes a new timestamped private receipt, never prior evidence.

launch-local-app start is an owned foreground server. Start only after check-inputs and runtime SQL identity checks succeed; reuse if its lifecycle PID, heartbeat and listener already match.

실제 Auth 검사 도구 작성 지점: `.local/coupon-wallet-20261115/coupon-auth-run.mjs (NOT_YET_CREATED)`. 아직 작성·실행하지 않았다. 기존 helper `source/scripts/e2e/isolated-harness.mjs`의 createHarness({configPath, label, minimumSql:169}), login(role), visit(role, route), api(role, route, body, method), step(name, role, fn), handle.sql (read-only baseline transaction), finish()를 사용한다.

1. First read private.benefit_settings, benefit_policies, benefit_wallets, benefit_coupons, benefit_events, benefit_attendance and participant rows in read-only DB transaction; persist row counts and deterministic hashes before any Auth/UI checks. Scope owned synthetic A/B IDs privately; no value edits.
2. Reuse owned synthetic A/B/customer/admin email credentials from existing private config. Actual guest MyPage coupon link -> email login -> /benefits?view=coupons -> refresh/relogin/account switch/logout, using only existing data.
3. Inspect customer/admin benefit read response Cache-Control private,no-store and Vary; verify anonymous HTML excludes private coupon data. Test authenticated other-owner IDs with read-only API only.
4. Compare after-read table counts and hashes to baseline. If original A has no coupons, record actual empty state and keep positive existing-coupon assertion BLOCKED; do not manufacture coupons or alter time/policy.
5. For CM-0111-03 read appropriate owned synthetic ticket current status and revision first. Verify current selection and initial disabled save without a write. Before any explicit status transition confirm the ticket is disposable and no protected evidence is overwritten; otherwise leave actual update unexecuted.

[이번 실행 근거](evidence/coupon-wallet-support-summary-2026-11-15.json)
