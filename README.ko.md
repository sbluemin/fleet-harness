<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet 로고" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  <b>여러 코딩 에이전트를 하나의 조용한 로컬 우선 콘솔에서 지휘하세요.</b><br/>
  상설 사령관에게 일을 맡기고, Claude Code와 Antigravity를 넘나들며 자율 목표를 완수하게 하고,<br/>
  데스크톱·3D 마을·바탕화면 오버레이·스마트폰 어디서나 지휘권을 쥐세요.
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
  <a href="#왜-fleet인가">한눈에 보기</a> ·
  <a href="#주요-기능-쇼케이스">기능 쇼케이스</a> ·
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="#기본은-로컬-우선">보안</a> ·
  <a href="#문서-및-링크">문서</a>
</p>

<p align="center">
  <img src=".github/commodore.webp" alt="Fleet Console 데스크톱: 상태 칩, 정렬된 임무 진행 링, 활성 목표 카드, 사령관·목표·태스크포스 사이드바가 표시된 사령관 워크스페이스" width="100%" />
</p>

---

## 왜 Fleet인가

대부분의 에이전트 도구는 작업마다 채팅 탭 하나에 사람을 묶어 둡니다. **Fleet**은 내 머신을 체계적인 함대 지휘소로 바꿉니다. 상설 사령관이 계획·위임·기억·실행을 프런티어 모델 전반에서 굴리고, 사람이 직접 판단해야 할 결정만 가져옵니다.

| 핵심 축 | 하는 일 |
| :--- | :--- |
| **사령관 & 목표(Objectives)** | 상설 조정자인 사령관이 프로젝트 폴더(**작전 구역·Theater**), 장기 기억, 플러그인, 루틴을 소유합니다. 목표를 열면 지휘관이 최대 50개 임무를 설계하고 실시간 임무 그래프와 밀봉 증거, 회고까지 끝맺습니다. |
| **태스크포스 (정식 승격)** | 실험 설정 없이 언제든 여러 사령관을 한 방에 모읍니다. 전체 폭 대화에서 각자 자기 작전 구역을 바탕으로 논의하고, 결론에서 바로 목표를 생성합니다. |
| **더 월드 & 데스크톱 컴패니언** | 눈 내리는 3D 함대 마을(**더 월드**)에서 상황실·원탁 회의·3D Git 워크트리 깃발을 둘러보거나, **데스크톱 컴패니언**(`Alt+Shift+M`)으로 macOS·Windows 바탕화면에 사령관을 띄워 두고 바로 대화·승인합니다. |
| **신경망 (Neural Atlas)** | 사령관의 장기 기억 지도를 우측 카드로 탐색하고, 기억 본문 검색·출처 목표 대화 점프·최근 갱신/재검증 필요 필터·사람 말을 보호하는 기억 정리를 수행합니다. |
| **공유 브라우저 & 컴퓨터 유즈** | 사령관 채팅 안 실시간 탭 미리보기와 조건부 배치 중단을 지원하는 **플릿 브라우저**, 포인터를 뺏지 않고 macOS·Windows 앱을 여럿 동시 조작하는 **다중 에이전트 컴퓨터 유즈**를 제공합니다. |
| **듀얼 런타임 & 모델 게이트웨이** | **Claude Agent SDK**(Claude Code CLI)와 **Antigravity(`agy` CLI)** 듀얼 런타임으로 동작하며(Antigravity 채팅은 Claude Code CLI 불필요), Codex·Gemini·Grok(xAI)·Muse Code·OpenCode Go·Anthropic API·Claude를 쿼터 기반으로 라우팅합니다. |

### 지휘 아키텍처

```text
사람 (웹 브라우저 · macOS/Windows 데스크톱 · 데스크톱 컴패니언 · Android/iOS)
  │
  ▼
사령관 (상설 조정자 · 작전 구역 · 신경망 · 루틴 · 플러그인)
  ├── 태스크포스 (정식) ────► 다중 사령관 합동 논의 ──► 즉시 목표 생성
  └── 목표 (Objectives) ────► 지휘관 (임무 그래프 도크 · 세로 진행선 · OpenUI)
                               └── 구성원 (역할별 모델 & 추론 강도)
                                     ├── 듀얼 런타임: Claude Agent SDK · Antigravity (agy CLI)
                                     ├── 모델 게이트웨이: Claude · Anthropic · Codex · Gemini · xAI · Muse Code · OpenCode Go
                                     └── 공유 실행 도구: 플릿 브라우저 · 다중 에이전트 컴퓨터 유즈
```

---

## 주요 기능 쇼케이스

### 1. 목표, 실시간 임무 그래프 도크 & OpenUI

사령관에게 목표를 맡기면 지휘관이 최대 **50개 임무**로 계획을 나누고, 간결한 달성 기준을 제안하며, 서로 다른 모델과 추론 강도를 가진 구성원에게 일을 위임합니다.

- **임무 그래프 도크(Mission Graph Dock):** 지휘관 채팅을 떠나지 않고 대화 옆이나 아래에 실시간 임무 선후 그래프를 고정하고, 세로/가로 방향 전환과 가장자리 드래그로 크기를 조절합니다.
- **세로 진행선 그룹 대화:** 지시와 오케스트레이션에서 구성원 보고, 지휘관 응답까지 하나의 세로 진행선으로 이어집니다. 지휘관 답변은 말풍선 대신 긴 기록을 접고 펼칠 수 있는 인라인 본문으로 표시됩니다.
- **한눈에 들어오는 상태 정렬:** 목표 이름 앞 상태 칩으로 응답·검토 대기를 바로 포착하고, 임무 수가 달라도 진행 링이 한 줄로 정렬되며, 완료된 목표와 유휴 세션의 메모리는 기록 손실 없이 자동 회수됩니다.
- **OpenUI 시각화 블록:** 사령관과 지휘관이 긴 글 대신 라이브 사령관·목표 카드, 통계, 비율 바, 복사 가능한 경로·diff 스니펫, 탭, 체크리스트, 입력창 초안 채우기 버튼 같은 인터랙티브 시각 카드로 보고합니다.

<p align="center">
  <img src=".github/objective.webp" alt="지휘관 채팅 옆에 크기 조절 가능한 임무 그래프 도크가 고정되고, 지시·구성원 보고·인라인 지휘관 본문과 OpenUI 시각 카드가 세로 진행선으로 이어진 목표 화면" width="100%" />
</p>

### 2. 더 월드(The World) — 3D 함대 마을

설정 → 실험 기능에서 **더 월드**를 켜면 모든 사령관·지휘관·구성원이 살아 움직이는 3D 데스크톱 마을이 열립니다. **기본 눈 날씨**, 시간대 적응형 글래스 HUD, 부드러운 포물선 비행 이동, **18종 사령관 실루엣**과 승격 퀘이커 모자까지 갖췄습니다.

- **상황실(War Room) & 공유 구역 아틀라스:** 함대 전체의 공유 작전 구역을 상황실 아틀라스에서 한눈에 조망하고, 미커밋 변경 필터와 합동 워크플로를 바로 실행합니다.
- **구역별 Git 현황 & 3D 깃발 표식:** 각 작전 구역의 Git 브랜치, 미커밋 변경 수, 워크트리 현황을 마을 안 **3D 깃발 표식**으로 바로 확인하고 원클릭 Git 점검 초안을 작성합니다.
- **합동 원탁 회의, 아침 점호 & 풍차 루틴 관리:** 태스크포스 **원탁 회의**를 열고, 18명 사령관이 줄지어 모이는 **아침 점호(Morning Standup)**를 진행하며, 마을 **풍차**에서 반복 루틴을 직접 관리합니다.
- **함대 기억 서고 & 인월드 권한 승인:** **함대 기억 서고(Fleet Memory Archive)**에서 공유 구역의 사령관 기억을 검색·비교·인용하고, 실시간 작업 티커와 인월드 권한 승인 창으로 마을을 떠나지 않고 지휘를 이어 갑니다.

<p align="center">
  <img src=".github/world.webp" alt="눈이 내리는 더 월드 3D 함대 마을: 18종 사령관 실루엣, 구역별 Git 브랜치와 워크트리 3D 깃발 표식, 상황실 공유 구역 아틀라스, 실시간 티커와 인월드 HUD" width="100%" />
</p>

### 3. 데스크톱 컴패니언 — 바탕화면 3D 오버레이

**macOS와 Windows**에서 작업 중인 모든 앱 곁에 함대를 두세요. 더 월드 실험 설정 아래 **데스크톱 컴패니언**을 켜면 빈 영역은 클릭이 통과되는 3D 사령관 오버레이가 바탕화면에 떠 있습니다.

- **자동 전환 & 전역 단축키·멀티모니터:** 메인 창을 닫으면 컴패니언 모드로 자동 전환되며, 트레이·메뉴·사용자 지정 전역 단축키(기본 **`Alt+Shift+M`**)로 켜고 끄거나 잠시 숨길 수 있습니다. 멀티모니터에 흩어진 캐릭터를 한곳에 모으거나 배치를 초기화하고 재시작 뒤에도 위치를 유지합니다.
- **바탕화면 채팅에서 끝내는 승인·검토(로컬·원격·WSL 통합):** 캐릭터를 눌러 로컬·원격·WSL 콘솔 전체의 목표, 밀봉 증거, 후속 인계, 인라인 달성 기준 승인, 대기 중인 도구 실행 권한 요청까지 바탕화면 채팅 안에서 바로 처리합니다.
- **주의 우선 스위처 & 배지:** 바탕화면 주의·오류 배지, 호버 이름표, 키보드 순환을 지원하는 주의 우선 스위처로 응답이 필요한 사령관을 찾아 즉시 대화하거나 메인 창으로 이동합니다.

<p align="center">
  <img src=".github/companion.webp" alt="macOS·Windows 바탕화면에 떠 있는 데스크톱 컴패니언 3D 오버레이: 주의 배지, 호버 이름표, 인라인 목표 기준 승인과 도구 권한 요청을 처리하는 바탕화면 채팅 창" width="100%" />
</p>

### 4. 신경망(Neural Atlas) — 사령관 장기 기억 지도

사령관마다 갈래·주제·목표별로 쌓이는 **신경망 기억 지도**를 가집니다. 데스크톱 대화 우측 레일에서 컨텍스트·목표·루틴을 놓치지 않은 채 채팅과 지도를 오갑니다.

- **기억 본문 검색 & 출처 목표 이동:** 기억 본문을 검색해 해당 노드로 바로 점프하고, 기억의 출처에서 그 기억이 태어난 목표 대화로 즉시 이동합니다.
- **최근 갱신·재검증 필터 & 점검 초안:** 최근에 바뀐 기억이나 다시 확인할 때가 된 기억만 걸러 보고, 상세 카드에서 사령관 채팅으로 재검증 요청 초안을 바로 띄웁니다.
- **사람 말을 보호하는 기억 정리:** 사령관이 유휴 시간이나 요청 시 모든 갈래의 기억을 정리합니다. 사람이 직접 남긴 말은 보호되며, 보관한 기억은 언제든 복원할 수 있습니다.

<p align="center">
  <img src=".github/neural-atlas.webp" alt="사령관 신경망 기억 지도: 인터랙티브 그래프와 우측 상세 카드, 기억 본문 검색, 최근 갱신·재검증 필요 필터, 출처 목표 대화 바로가기" width="100%" />
</p>

### 5. 태스크포스(TaskForce) — 사령관 합동 논의 정식 기능

**태스크포스**가 정식 기능(GA)으로 승격되어 실험 설정 없이 바로 쓸 수 있습니다. 여러 작전 구역에 걸친 설계·릴리스·협업 판단이 필요할 때 사령관들을 한 방에 모으세요.

- **전체 폭 대화 & 카드형 관리:** 논의 설정, 참여 멤버, 활동 내역이 대화 폭을 줄이지 않는 카드로 열립니다.
- **논의에서 곧바로 목표 실행:** 각 사령관이 자기 작전 구역과 공유 이미지를 바탕으로 의견을 내고, 방향이 정해지면 그 자리에서 바로 목표를 열어 실행에 옮깁니다.

<p align="center">
  <img src=".github/taskforce.webp" alt="태스크포스 정식 합동 논의 화면: 여러 사령관이 전체 폭 대화에서 의견을 나누고, 카드형 멤버·활동 패널과 논의에서 곧바로 생성된 목표가 표시됨" width="100%" />
</p>

### 6. 플릿 브라우저 & 다중 에이전트 컴퓨터 유즈

내 마우스와 키보드를 뺏기지 않으면서도 에이전트에게 실제 브라우저와 네이티브 앱을 안전하고 투명하게 맡길 수 있습니다.

- **플릿 브라우저 (데스크톱):**
  - 대화 옆 도킹 또는 분리 창으로 열리며, 사령관별 격리된 **에이전트 스페이스**에서 내 탭과 로그인을 함께 씁니다.
  - 사령관 채팅 안 **실시간 탭 미리보기**로 사령관과 소속 목표의 누가 어느 탭을 쓰는지 보고 클릭 한 번으로 이동합니다.
  - 조건이 맞지 않으면 작업을 멈추는 **조건부 배치 중단**, 한 요청에서 **두 업무 탭 상태 비교**, **섀도 DOM** 컨트롤 인식을 지원합니다.
  - 페이지에 주석을 달아 에이전트에게 넘기고, 에이전트의 **인계 요청**에서는 시간을 연장하거나 완료 표시 없이 제어권을 돌려줄 수 있습니다.
- **다중 에이전트 컴퓨터 유즈 (macOS & Windows):**
  - macOS와 Windows(Windows 데스크톱이 관리하는 WSL 콘솔 포함)에서 **여러 에이전트가 서로 다른 네이티브 앱을 동시에** 백그라운드로 조작하며 내 포인터를 움직이지 않습니다.
  - 사령관 채팅에서 세션별 **조작자 이름과 공유 화면 미리보기**를 각각 확인하고, 다른 작업은 둔 채 원하는 에이전트만 개별 중지할 수 있습니다.
  - macOS Swift 헬퍼와 더불어, Windows x64 데스크톱 앱에 x64 및 **ARM64 Windows 네이티브 헬퍼**를 함께 동봉해 별도 런타임 설치 없이 동작합니다.

<p align="center">
  <img src=".github/browser.webp" alt="사령관 대화 옆에 열린 플릿 브라우저: 작업 중인 에이전트가 표시된 채팅 내 실시간 탭 미리보기, 스페이스 분리 탭 레일, 인계 컨트롤과 도킹·분리 창" width="100%" />
</p>

### 7. 듀얼 런타임 & 모델 게이트웨이

Fleet은 더 이상 단일 런타임이나 공급자에 묶이지 않습니다. 이미 가진 구독과 API 키로 최고의 코딩 런타임과 프런티어 모델을 한곳에서 조합하세요.

- **Claude Agent SDK + Antigravity(`agy` CLI) 듀얼 런타임:** Claude Code 세션과 함께 **Antigravity** 모델(Gemini 4 Neon·Carbon·Hydrogen, `agy` 경유 Claude 등)을 필요 시 Fleet 도구 로딩과 함께 네이티브로 실행합니다. **Antigravity 사령관·지휘관 채팅은 Claude Code CLI 없이도 동작합니다.** 두 런타임 모두 Fleet 플러그인과 함께 각 CLI 홈의 스킬·플러그인·MCP 서버를 그대로 활용합니다.
- **통합 모델 게이트웨이:** **Claude**, **Anthropic API**, **Codex**(크레딧 잔액 표시 포함), **Gemini**, **Grok(xAI)**, **Muse Code**, **OpenCode Go**, **Antigravity**를 하나의 메뉴에서 선택합니다. 역할별 모델과 추론 강도를 지정하고, 켜 둔 공급자 중 남은 쿼터가 넉넉한 순으로 자동 선택하며 자격 증명은 로컬 Console에 머뭅니다.
- **예측 가능한 API 예산:** Gemini·Anthropic API 키 예산은 주간 자동 초기화 없이 누적 관리되며, 예산을 다시 저장하면 사용액을 0부터 새로 셉니다.
- **멀티 서버 번들 화면:** Fleet Desktop(`fleet-desktop://app`)과 Mobile은 Console 화면을 앱 안에 직접 번들해 로컬 홈 콘솔, 관리형 WSL 콘솔, 원격 HTTPS 콘솔 사이를 새로고침 없이 오갑니다.

<p align="center">
  <img src=".github/gateway.webp" alt="모델 게이트웨이 설정: Claude Agent SDK와 Antigravity CLI 듀얼 런타임, 활성화된 프런티어 공급자 목록, 공급자별 쿼터 링, 주간 초기화 없는 Gemini·Anthropic API 예산" width="100%" />
</p>

### 8. 데스크톱부터 스마트폰까지, 어느 기기에서나

세션은 브라우저 탭이 아니라 내 머신에 살아 있습니다. 창을 닫거나 기기를 바꿔도 함대는 멈추지 않습니다.

- **데스크톱 앱 (macOS & Windows):** 플릿 브라우저, 다중 에이전트 컴퓨터 유즈, 데스크톱 컴패니언, 자동 런타임 관리, Windows용 관리형 **WSL 콘솔**을 품은 Electron 셸입니다. *(Linux 데스크톱은 지원하지 않습니다.)*
- **원격 브라우저 & 멀티 콘솔 접속:** 다른 컴퓨터나 스마트폰 브라우저를 HTTPS로 안전하게 페어링합니다.
- **Android & iOS 앱 (테스터 배포):** 페어링한 **모든 콘솔의 사령관을 홈 화면 한 목록**에서 보고, 이동 중에도 달성 기준·권한을 승인하고 대화에 바로 합류합니다.

<p align="center">
  <img src=".github/mobile.webp" alt="스마트폰의 Fleet: 여러 페어링 콘솔의 사령관 통합 목록과 실시간 목표 진행·승인 제어를 보여주는 모바일 화면" width="320" />
</p>

---

## 빠른 시작

### 방법 A: 데스크톱 앱 (macOS·Windows 권장)

[GitHub Releases](https://github.com/sbluemin/fleet-harness/releases/latest)에서 **macOS** 또는 **Windows**용 최신 **Fleet Console Desktop** 설치 파일을 받으세요. 첫 실행 시 검증된 관리형 Console 런타임을 자동으로 준비하고 번들 화면을 바로 열어 플릿 브라우저·컴퓨터 유즈·더 월드·데스크톱 컴패니언을 즉시 쓸 수 있습니다.

### 방법 B: CLI & 브라우저 콘솔

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

`fleet console`을 실행하면 로컬 Console 서버가 시작되고 루프백 접속 주소가 출력됩니다. 아무 브라우저에서나 여세요.

### 요구 사항

- **Node.js 20.19 이상** (CLI 설치 시 필요, 데스크톱 앱은 검증된 자체 Node 런타임 관리)
- **로그인된 에이전트 CLI 중 하나 이상:** **Claude Code CLI** 및/또는 **Antigravity CLI (`agy`)**

### 주요 CLI 명령어

```bash
fleet console          # 로컬 Console 서버 실행 (start | stop | restart | status)
fleet gateway          # 모델 게이트웨이 대화형 설정 (models | status | set)
fleet update           # Fleet Console 업데이트 (--check로 설치 없이 확인)
fleet status           # 로컬 Console 서버 상태 확인
```

---

## 기본은 로컬 우선

- **켜기 전까지 루프백 전용:** 원격 접속을 직접 켜기 전까지 Console 서버는 오직 localhost에서만 수신합니다.
- **15분 일회용 페어링 링크:** 원격 접속은 15분 뒤 만료되는 QR 코드와 일회용 `fleet://join?code=...` 링크로 기기를 연결하며, 트래픽 전송 전에 실시간 TLS 인증서 지문 검증과 명시적 승인을 거칩니다.
- **데이터는 내 디스크에:** 세션, 신경망 기억, 설정, 게이트웨이 자격 증명, 기록은 모두 `~/.fleet` 아래에 로컬 저장됩니다. 데스크톱 앱에서는 서버 주소, 인증서 핀, 락 토큰, 암호화된 중계 쿠키가 렌더러 코드와 격리된 메인 프로세스에만 머뭅니다.

---

## 문서 및 링크

- [프로젝트 사이트](https://sbluemin.github.io/fleet-harness/?lang=ko)
- [데스크톱 가이드](runtime/fleet-desktop/README.md)
- [Fleet 개발 참고서](docs/fleet-development-reference.md)
- [변경 기록](CHANGELOG.ko.md)
- [최신 릴리스](https://github.com/sbluemin/fleet-harness/releases/latest)

<sub>스크린샷은 예시 데이터를 넣은 격리된 데모 Console에서 찍었습니다.</sub>

## 라이선스

[MIT](LICENSE)
