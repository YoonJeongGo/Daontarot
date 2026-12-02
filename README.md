# 다온신타로

## Windows PC에서 켜기

1. [최신 개발판 ZIP 받기](https://github.com/YoonJeongGo/Daontarot/archive/refs/heads/main.zip)를 누릅니다. 다운로드가 끝나면 ZIP을 우클릭해 **모두 압축 풀기**를 선택합니다.
2. 압축을 푼 `Daontarot-main` 폴더에서 **`start-local.cmd`를 더블클릭**합니다. 첫 실행에는 인터넷이 필요합니다. 실행기가 공식 Node.js 24.22.3과 Bun 1.4.4를 받아 SHA-256을 확인하고, 기존 `source/bun.lock`에 고정된 의존성을 설치합니다. 도구는 이 폴더의 `.local`에 설치되며 관리자 권한이 필요하지 않습니다.
3. 브라우저에서 [다온신타로 홈](http://127.0.0.1:5180/)이 열립니다. 사용하는 동안 실행 창을 열어 두고, 종료하려면 그 창에서 **Ctrl+C**를 누릅니다. 다음번에도 같은 파일을 더블클릭하면 됩니다.

Windows x64용입니다. 5180 포트를 사용 중이면 이 폴더에서 PowerShell을 열고 `.\start-local.cmd -Port 5182`를 실행하세요.

## VS Code에서 이어서 개발하기

최초 실행을 한 번 마친 후 **File → Open Folder**로 압축을 푼 폴더 안의 [source](source)를 엽니다. 코드 파일을 수정하고 저장하면 개발 화면에 반영됩니다. VS Code 안에서 실행하려면 **Run → Run Without Debugging (Ctrl+F5) → 다온신타로 실행**을 선택하세요. 이 설정은 5181 포트를 사용합니다.

Git을 쓰면 다음 명령으로 같은 프로젝트를 받을 수 있습니다.

```powershell
git clone https://github.com/YoonJeongGo/Daontarot.git
Set-Location Daontarot
.\start-local.cmd
```

## 포함된 개발판

2026년 12월 2일 07판의 제품 파일 1,361개입니다. 최종 소스 지문은 `453031f24152c39e2ea543a45aaf9c3ebe4e3b8b43f03d7c180afb4df44a118d`입니다. 07판 전체 회귀는 초기 3,837건 통과, 같은 지문의 재검사 결과까지 대조해 3,843건 통과했습니다.

- [개발 소스·실행 설명](source/README.md)과 [개발 인계 기록](source/HANDOFF.md)
- [ChatGPT 검토 ZIP](handoff/daon-chatgpt-review-20261202-ui-ux-07.zip) · 497개 요구, 구조·행위 PDF와 UTF-8 텍스트, 실제 검사 결과
- [전체 소스 복구 ZIP](handoff/daon-source-recovery-20261201-windows.zip) · [파일별 크기·SHA-256](handoff/source-files.json) · [두 ZIP의 SHA-256](handoff/ZIP-SHA256.txt)

이전 인계 문서의 드라이브 경로는 당시 PC 기준입니다. 새 PC에서는 다운로드한 폴더를 사용하세요. 로컬 홈과 공개 화면은 확인할 수 있고, 실제 로그인·개인 예약 조회와 저장에는 별도 Auth·DB 설정이 필요합니다. 초기 실행은 운영 DB·결제·외부 AI·배포를 설정하지 않습니다.
