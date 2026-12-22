<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet 로고" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  내 컴퓨터에서 여러 코딩 에이전트에게 일을 맡기고 한곳에서 결과를 검토하세요.
</p>

<p align="center">
  <a href="https://github.com/sbluemin/fleet-harness/releases/latest"><img src="https://img.shields.io/github/v/release/sbluemin/fleet-harness?style=flat-square&color=c9a455&label=release" alt="최신 릴리스"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c9e92?style=flat-square" alt="MIT 라이선스"></a>
  <a href="https://sbluemin.github.io/fleet-harness/?lang=ko"><img src="https://img.shields.io/badge/site-sbluemin.github.io-2b2f38?style=flat-square" alt="프로젝트 사이트"></a>
  <img src="https://img.shields.io/badge/node-20.19%2B-3b5998?style=flat-square" alt="Node.js 20.19 이상">
  <img src="https://img.shields.io/badge/desktop-macOS%20%7C%20Windows-4a5568?style=flat-square" alt="macOS 및 Windows 데스크톱">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>한국어</b>
</p>

<p align="center">
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="#주요-기능">주요 기능</a> ·
  <a href="#계정과-모델">계정과 모델</a> ·
  <a href="#원격-접속">원격 접속</a> ·
  <a href="#문서-및-링크">문서 및 링크</a>
</p>

<p align="center">
  <img src=".github/commodore.webp" alt="Fleet 콘솔에서 부표 상태를 보고하는 Atlas와 오른쪽 목표 패널" width="100%" />
</p>

## 빠른 시작

Fleet을 실행할 컴퓨터에는 Claude Code, Codex, Antigravity(`agy`) 중 하나 이상이 필요합니다. macOS와 Windows에서는 모델 → CLI 런타임에서 설치할 수 있습니다.

### 데스크톱 앱

[macOS 또는 Windows용 Fleet Console Desktop](https://github.com/sbluemin/fleet-harness/releases/latest)을 내려받으세요. 처음 열면 앱이 Node.js를 준비하고 로컬 콘솔을 시작합니다.

### 터미널과 브라우저

Node.js 20.19 이상에서 아래 명령을 실행하세요. `fleet console`이 출력한 주소를 브라우저에서 여세요.

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

### 첫 목표 맡기기

1. 사이드바의 모델 → 공급자 연결에서 로그인하고 라우팅 풀에 모델을 추가하세요.
2. 사령관을 만들거나 선택하고 프로젝트 폴더를 작전 구역으로 추가하세요. 사령관마다 폴더 목록과 기억이 따로 있습니다.
3. 원하는 결과를 구체적으로 알려 주세요. 예를 들어 “통신이 끊긴 부표도 지도에 남겨 줘. North Sound 데이터로 테스트해 줘”라고 요청할 수 있습니다.

## 주요 기능

### 목표

지휘관이 목표 하나를 최대 50개 임무로 나눠 에이전트에게 맡깁니다. 대화 옆에서 계획과 진행 상황, 결과를 확인하세요.

사이드바에서 지휘관을 누르면 목표 패널이 열립니다. 같은 행을 다시 누르면 지휘관과 대화할 수 있습니다.

<p align="center">
  <img src=".github/objective.webp" alt="North Sound 부표 지도 작업의 임무 진행 상황과 테스트 결과" width="100%" />
</p>

### 더 월드

3D 마을에서 사령관을 만나고 퀘스트 게시판에서 진행 중인 목표를 확인하세요.

설정 → 실험 기능에서 더 월드를 켜세요.

<p align="center">
  <img src=".github/world.webp" alt="더 월드의 눈 덮인 마을을 둘러보는 사령관" width="100%" />
</p>

### 데스크톱 컴패니언

메인 창을 열지 않고도 바탕화면의 제독을 통해 승인·질문·검토를 처리하고, 일을 맡기고, 작전을 입안할 수 있습니다. 사령관이나 목표를 누르면 Fleet Console에서 열립니다.

데스크톱 앱의 설정 → 실험 기능에서 데스크톱 컴패니언을 켜세요. 더 월드와 제독도 함께 켜집니다. 대화창을 여닫는 기본 단축키는 `Alt+Shift+M`입니다.

<p align="center">
  <img src=".github/companion.webp" alt="데스크톱 컴패니언에서 통신이 끊긴 부표를 어떻게 표시할지 묻는 Atlas" width="100%" />
</p>

### 신경망

지난번에 내린 결정이 궁금하다면 사령관의 기억을 검색하세요. 출처를 누르면 당시 목표를 논의한 대화로 돌아갑니다.

<p align="center">
  <img src=".github/neural-atlas.webp" alt="부표의 마지막 위치를 표시하기로 한 결정과 관련 기억을 연결한 신경망" width="100%" />
</p>

### 태스크포스

여러 프로젝트의 사령관을 한자리에 모아 의견을 들어 보세요. 방향이 정해지면 그 자리에서 새 목표를 만들 수 있습니다.

<p align="center">
  <img src=".github/taskforce.webp" alt="연결이 끊긴 부표를 지도에 표시할 방법을 논의하는 사령관 세 명" width="100%" />
</p>

### 플릿 브라우저와 컴퓨터 사용

데스크톱 앱의 대화창에서 `@`를 입력해 에이전트가 살펴볼 브라우저 탭을 고르세요. 탭은 사령관별로 나뉘고 로그인 상태는 공유합니다.

macOS와 Windows에서는 여러 에이전트가 서로 다른 앱을 동시에 다룰 수 있습니다. 컴퓨터 사용은 기본으로 켜져 있으며 목표마다 승인이 필요합니다. 설정 → 컴퓨터 사용에서 관리하세요.

<p align="center">
  <img src=".github/browser.webp" alt="대화창의 @ 메뉴와 플릿 브라우저에 열린 부표 지도" width="100%" />
</p>

### 모바일

테스터용 iOS와 Android 앱에서는 연결한 모든 콘솔의 사령관이 한 목록에 표시됩니다. 전체 제어 권한으로 연결하면 휴대폰에서 결과를 검토하고 요청을 승인할 수 있습니다.

<p align="center">
  <img src=".github/mobile.webp" alt="사령관별 상태와 최근 메시지를 보여 주는 Fleet iOS 앱의 목록" width="320" />
</p>

## 계정과 모델

역할별로 모델과 추론 강도를 지정하세요. 자동으로 선택하면 Fleet이 남은 한도를 고려해 모델을 고릅니다.

- Claude Code와 Codex는 계정마다 별도 CLI 홈을 사용합니다. Antigravity는 전용 홈 하나를 사용합니다.
- Anthropic API 키는 로그인하지 않은 별도 Claude Code 세션을 시작할 때 환경 변수로만 전달합니다. 빠른 모드는 꺼집니다.
- Fleet은 개인 CLI 홈에서 로그인 정보나 플러그인을 가져오지 않습니다. 업데이트 후에는 구독 계정마다 다시 로그인하세요.

계정이나 공급자를 바꾸거나 콘솔을 재시작하면 새 CLI 대화가 시작됩니다. 이전 기록과 목표 보드는 남습니다.

## 원격 접속

기본적으로 콘솔은 localhost에서만 연결을 받습니다. 세션과 기억, 설정은 콘솔을 실행하는 컴퓨터의 `~/.fleet`에 저장됩니다.

다른 기기를 연결하려면 설정에서 원격 접속을 켜세요. 데스크톱 앱이나 모바일 앱에서만 연결할 수 있습니다. 브라우저로는 로컬 콘솔에만 접속할 수 있습니다.

15분 안에 휴대폰으로 QR 코드를 스캔하거나 앱에 일회용 `fleet://join?code=...` 링크를 붙여 넣으세요. 앱이 연결 요청을 보내기 전에 TLS 인증서 지문을 확인합니다.

## 주요 CLI 명령어

```bash
fleet models [--json]  # 모델 조회 전용 (변경은 모델 화면에서)
fleet console          # 로컬 Console 서버 실행 (start | stop | restart | status)
fleet update           # Fleet Console 업데이트 (--check로 설치 없이 확인)
fleet status           # 로컬 Console 서버 상태 확인
```

## 문서 및 링크

- [프로젝트 사이트](https://sbluemin.github.io/fleet-harness/?lang=ko)
- [콘솔 가이드](runtime/fleet-console/README.md)
- [데스크톱 가이드](runtime/fleet-desktop/README.md)
- [Fleet 개발 참고서](docs/fleet-development-reference.md)
- [변경 기록](CHANGELOG.ko.md)
- [최신 릴리스](https://github.com/sbluemin/fleet-harness/releases/latest)

<sub>모든 화면은 예시 데이터를 넣어 촬영했습니다.</sub>

## 라이선스

[MIT](LICENSE)
