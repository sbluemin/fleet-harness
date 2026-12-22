# Privacy Policy — Fleet Console mobile app

> For the native beta, see [distribution and reconnection](DISTRIBUTION.md). It does not import the previous beta's saved connections.

_Last updated: 2026-12-22_

Fleet Console for iPhone, iPad, and Android is a client for a **Fleet Console you run yourself**, on
your own machine. It is not a hosted service. There is no Fleet account, and we operate no server the
app talks to.

## What we collect

Nothing. The app contains no analytics, no crash reporting, no advertising, and no telemetry of any
kind, and it sends us no data.

One exception is not ours to make. While the app is distributed as a beta through **TestFlight** or
**Firebase App Distribution**, Apple and Google give us the tester list — the email address you used
to accept the invitation — along with any crash report or feedback **you choose to send** through
their tools. That collection is theirs, and it is governed by
[Apple's](https://www.apple.com/legal/privacy/) and [Google's](https://policies.google.com/privacy)
privacy policies.

## What stays on your device

Pairing data and screen state are kept in app-private storage and never leave the device:

- the address and display label of each Console you paired with, the access grant it issued, and the
  TLS certificate pinned for it
- session and pairing cookies your Console sets for your device
- screen preferences and local screen memory (device storage), such as appearance and language
  settings, interface layout preferences, and per-Console UI state

Removing a paired Console in the app removes its pairing record, cookies, and per-Console screen
state; deleting the app removes all local data including device storage.

## What leaves your device

Only traffic to the Fleet Console(s) you paired with. The app opens no other connection of its own.

The Fleet Console interface is bundled inside the app rather than downloaded from your Console. Only
API requests, event streams, and WebSocket traffic are sent to the Console(s) you paired with.
External links you explicitly choose to open are handed off to your device's browser.

## Permissions

- **Camera** — used to read a Console access link from a QR code and to take a photo you choose to
  attach to a message. QR scanning frames are neither stored nor transmitted; a photo you capture is
  sent only to the paired Console where you attach it (and replaced or discarded if you edit or
  remove it before sending).
- **Photos (Add Only)** (iOS) — used only to save an image you explicitly choose to save from a
  conversation or viewer into your Photos library. Selecting existing photos or files uses the
  system picker, so the app receives only the items you choose; clipboard images or text are read
  only when you explicitly tap paste.
- **Local network** (iOS) — used only to reach a Console running on your own network.

## Children

The app is a developer tool and is not directed at children.

## Changes

Changes to this policy are published in this file. Its full history is public in the repository.

## Contact

Questions about this policy: open an issue at <https://github.com/sbluemin/fleet-harness/issues>.

---

# 개인정보 처리방침 — Fleet Console 모바일 앱

> 네이티브 베타 앱은 기존 베타의 연결 정보를 가져오지 않습니다. [배포 및 재연결 방법](DISTRIBUTION.md)을 참고하세요.

_최종 수정: 2026-12-22_

iPhone·iPad·Android용 Fleet Console은 **사용자가 직접 실행하는 Fleet Console**에 접속하는
클라이언트입니다. 저희가 운영하는 서비스가 아니며, Fleet 계정도 없고, 앱이 접속하는 저희 서버도
없습니다.

## 수집하는 정보

없습니다. 앱에는 분석 도구, 크래시 리포팅, 광고, 그 어떤 형태의 텔레메트리도 들어 있지 않으며,
저희에게 데이터를 보내지 않습니다.

한 가지 예외는 저희가 정하는 것이 아닙니다. 앱이 **TestFlight** 또는 **Firebase App
Distribution**으로 베타 배포되는 동안, Apple과 Google은 테스터 목록(초대를 수락할 때 사용한 이메일
주소)과 **사용자가 직접 보내기로 선택한** 크래시 리포트·피드백을 저희에게 전달합니다. 이 수집은
Apple과 Google의 것이며 각사의
[Apple](https://www.apple.com/legal/privacy/) · [Google](https://policies.google.com/privacy)
개인정보 처리방침을 따릅니다.

## 기기에만 남는 정보

페어링 정보와 화면 상태는 앱 전용 저장소에 보관되며 기기를 벗어나지 않습니다.

- 페어링한 각 Console의 주소와 표시 이름, 그 Console이 발급한 접속 권한, 그리고 그 Console에 고정한
  TLS 인증서
- 기기에 대해 Console이 발급한 세션·페어링 쿠키
- 화면 설정과 화면 기억(기기 저장소): 외관·언어 설정, 화면 배치 선호, Console별 UI 상태

앱에서 해당 Console을 제거하면 그 Console의 페어링 정보·쿠키·Console별 화면 기억이 함께 사라지며,
앱을 삭제하면 기기 저장소를 포함한 모든 로컬 데이터가 삭제됩니다.

## 기기를 떠나는 정보

페어링한 Fleet Console과 주고받는 통신뿐입니다. 앱이 스스로 여는 다른 연결은 없습니다.

Fleet Console 화면은 앱 안에 실려 있으며, 서버에는 API 요청·이벤트 스트림·WebSocket 통신만
오갑니다. 사용자가 직접 열기로 선택한 외부 링크는 기기의 브라우저로 넘깁니다.

## 권한

- **카메라** — QR 코드에서 Console 접속 링크를 읽거나, 메시지에 첨부할 사진을 직접 촬영할 때만
  사용합니다. QR 스캔 프레임은 저장하지도 전송하지도 않으며, 촬영한 사진은 사용자가 첨부한 페어링
  Console로만 전달됩니다(전송 전 편집·삭제하면 교체되거나 취소됩니다).
- **사진 저장(추가 전용)**(iOS) — 대화나 이미지 뷰어에서 사용자가 직접 저장하기로 선택한 이미지만 사진
  앱에 저장할 때 사용합니다. 기존 사진이나 파일을 첨부할 때는 시스템 선택기를 사용하므로 사용자가 고른
  항목만 앱에 전달되며, 클립보드 이미지·텍스트는 사용자가 직접 붙여넣기를 눌렀을 때만 읽습니다.
- **로컬 네트워크**(iOS) — 사용자의 네트워크에서 실행 중인 Console에 접속할 때만 사용합니다.

## 아동

이 앱은 개발자 도구이며 아동을 대상으로 하지 않습니다.

## 변경

이 방침의 변경은 이 파일에 반영되며, 전체 이력은 저장소에 공개되어 있습니다.

## 문의

<https://github.com/sbluemin/fleet-harness/issues> 에 이슈로 남겨 주세요.
