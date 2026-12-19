# Fleet 모바일 네이티브 앱

iOS와 Android 앱에서 연결한 콘솔의 사령관을 한 목록으로 보고 대화와 목표를 관리한다. 두 앱 모두 콘솔의 HTTPS API로 통신한다.

전체 제어 권한으로는 실제 메시지를 보내거나 목표를 시작하고 중지할 수 있다. 검증에는 격리된 콘솔과 합성 데이터만 쓴다.

## 따로 빌드하기

`ios/`(SwiftUI)와 `android/`(Kotlin · Jetpack Compose)는 각각 해당 디렉터리만 복사해 빌드할 수 있어야 한다. Node.js, pnpm, Expo, React Native, WebView, `fleet-screen`, 콘솔 웹 번들, 실행 중인 서버는 필요 없다.

Debug는 개발용 앱 ID를 쓴다. [테스터용 Release](../DISTRIBUTION.md)는 기존 배포판의 앱 ID를 이어받는다.

### iOS

`ios/`에서 Xcode로 `FleetNative.xcodeproj`를 열고 iOS 17 이상 시뮬레이터를 선택한다. 터미널에서는 다음 명령으로 빌드한다.

```sh
xcodebuild -project FleetNative.xcodeproj -scheme FleetNative -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

테스트할 때는 본인이 만든 시뮬레이터의 `id=<UDID>`를 목적지로 지정하고 `build` 대신 `test`를 쓴다.

실기기용 Release 빌드는 Xcode에 Metal Toolchain이 있으면 `mongle.msl`에서 아바타 셰이더 두 개를 미리 컴파일한다. 도구가 없거나 시뮬레이터용으로 빌드하면 앱에 포함된 원본을 쓴다. 두 경우 모두 아바타를 처음 표시할 때 렌더링 파이프라인 두 개를 병렬로 준비한다.

### Android

`android/`에서 [로컬 SDK와 Gradle을 준비](android/README.md)한다. 상위 Expo 프로젝트에서 만든 Gradle 래퍼는 쓰지 않는다.

```sh
gradle :app:testDebugUnitTest :app:assembleDebug
```

API 26 이상 전용 AVD에 `app/build/outputs/apk/debug/app-debug.apk`를 설치한다.

## 연결 경계

### 기기 연결

기존 앱에서 업데이트한 경우에도 새 연결 링크가 필요하다. 콘솔에서 발급한 일회용 링크를 보안 입력란에 붙여 넣거나 QR 코드를 스캔한다. 카메라를 쓸 수 없으면 사진 한 장에서 QR 코드를 읽거나 링크로 연결한다.

앱은 `fleet://join` 처리기를 등록하지 않는다. 링크, QR 코드, 토큰, 지문, 요청 헤더, 쿠키는 로그나 캡처에 남기지 않는다.

### 인증과 저장

링크에 지정된 HTTPS 원점에만 연결한다. 요청 전에 TLS 1.2 이상, 인증서 유효 기간, 비 CA 리프, 정확한 DNS/IP SAN, 리프 DER의 SHA-256 지문을 확인한다. 인증서가 바뀌면 새 링크가 필요하다. HTTP 전환, 다른 원점으로 이동, 리디렉션, 신뢰 우회는 허용하지 않는다.

처음 연결할 때 `POST /api/v1/join`으로 `token`과 `device`를 보낸다. 세션은 원점과 포트에 묶고 쿠키의 `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`를 검증한다. 일회용 토큰과 세션 쿠키는 저장하지 않는다.

재접속에는 원점·포트·지문에 묶인 페어링 정보만 쓴다. 기존 앱의 저장소는 읽지 않는다.

- iOS는 기기 잠금을 해제해야 접근할 수 있는 기기 전용 Keychain에 저장한다. 무서명 시뮬레이터에서 Keychain 권한이 없으면 연결을 거부한다. 파일로 대체하지 않으며 저장소 주입 테스트와 실제 Keychain 영속화 검증을 구분한다.
- Android는 Keystore 키로 암호화한 AES-GCM 암호문을 백업 제외 영역에 저장한다.

### 권한별 조회

- 전체 제어에서는 `POST /api/v1/commodore/list`로 사령관 목록을 읽는다. 홈 개요와 목표 보드에서는 사령관별로 `POST /api/v1/objectives/state`를 호출해 진행 중인 목표를 읽는다.
- 모니터링에서는 `GET /api/v1/contract`로 세션을 확인한 뒤 `GET /api/v1/console-roster`의 제한된 목록만 표시한다. 목표는 요청하지 않는다.

조회만으로 대화나 에이전트를 시작하지 않는다. 콘솔을 바꾸거나 새 링크로 인증하면 이전 요청을 무효화하고 목록과 외형을 비운다.

### 콘솔 전환과 재접속

목록 위의 콘솔 이름을 눌러 연결을 관리한다. 닫기는 이 기기의 자동 재접속을 멈춘다. 잊기는 저장한 정보까지 지운다. 두 경우 모두 서버의 기기 등록은 유지된다.

콘솔이 세션을 종료하면 수동으로 다시 연다. 기기 등록이 해제되면 새 링크가 필요하다.

## 기능 대조표

전환 전 커밋 `6272638ac`의 `runtime/`을 기준으로 삼는다. 이전 파일은 `git show 6272638ac:runtime/<경로>`로 확인할 수 있다.

- `M`은 `fleet-mobile`
- `C`는 `fleet-screen/core/client/src/chrome/mobile`
- `F`는 `fleet-screen/features`

iOS와 Android 열은 소스에서 확인한 구현 범위다. 기존 앱과 동등한지는 두 플랫폼에서 각각 동작을 검증한 뒤 판단한다.

| 기존 사용자 동작 | 기준 코드 | iOS | Android | 전환 전 남은 확인 |
| --- | --- | --- | --- | --- |
| 연결 링크로 페어링, 오류 후 다시 시도 | `M/App.tsx`, `M/modules/fleet-console-view`, `C/mobile-consoles.tsx` | 링크·사진 QR·카메라, 권한별 명부 | 링크·사진 QR·카메라, 권한별 명부 | 양 OS 실기 카메라와 권한 변경, 기존 앱에서 외부 링크 처리 이전 시 냉간/웜 시작 |
| 여러 콘솔 저장·전환·이름 변경·닫기·다시 열기·잊기 | `M/web/server-runtime.ts`, `M/TRANSPORT_BLOCKERS.md` | Keychain·다중 콘솔 관리 | Keystore 암호화·다중 콘솔 관리 | 출시 전 실제 iOS Keychain 저장·재실행·잠금 상태 확인, 기존 앱 데이터 이전 여부 결정 |
| 홈에서 사령관과 활동 확인 | `C/mobile-home.tsx`, `F/commodore/client/commodore-list.ts` | 명부·선택·최근 내용·사령관과 TF 생성 | 명부·선택·최근 내용·사령관과 TF 생성 | 사령관 생성(홈 우측 상단 `+`·드로어 하단 새로 만들기), 사령관 목록 제목 오른쪽 `Flow` 진입, 정렬, 섹션·TF, 단일 화면 목표 칩과 대기 표시, 실시간 갱신 |
| 분할 홈에서 진행 목표 확인 | `C/mobile-home.tsx`의 `allActiveChips` | 목표명·사령관·진척·보드 진입 | 목표명·사령관·진척·보드 진입 | 사령관의 응답 상태와 무관하게 시작한 목표와 검토 대기를 표시한다. 실시간 활동과 목표 상세·편집 후 복귀를 확인한다. |
| 사령관 세부 화면과 TF 대화 | `F/commodore/client/commodore-mobile.tsx`, `commodore-mobile-memory.tsx`, `taskforce/taskforce.tsx`, `C/mobile-folder-sheet.tsx` | 아바타에서 이름·모습 편집, 작전 구역·루틴·정보·설정, 별도 TF 대화 | 아바타에서 이름·모습 편집, 작전 구역·루틴·정보·설정, 별도 TF 대화 | 편집 저장·취소, 대화 복귀, 폴더 신뢰 동의, 구성원·작전 구역별 권한과 상태 보존 |
| 사령관의 신경망·세션 | `F/commodore/client/commodore-map/map-view.tsx`, `C/mobile-commodore-sessions.tsx`, `F/commodore/client/commodore-mobile.tsx` | 기억 연결 탐색, 지휘관 세션 목록 | 기억 연결 탐색, 지휘관 세션 목록 | 대규모 기억에서 확대·이동·검색·선택, 사령관별 세션 분리, 단계별 복귀 |
| 목표·지휘관·대원 조회 및 진행 | `F/objectives/client/mobile.tsx`, `C/mobile-commander-sheet.tsx`, `C/mobile-objective-menu.tsx` | 목표를 누르면 지휘관 대화 대신 목표 상세 | 목표를 누르면 지휘관 대화 대신 목표 상세 | 세션 유무와 관계없이 상세 진입, 생성·계획·개시·지시, 미션과 기준, 결정·결과·인계·연장·후속·보관 |
| 대화 읽기·입력·첨부·중지·재시도 | `C/mobile-session-view.tsx`, `F/execution/client/agent`, `F/workspace/client/conversation` | 사령관 메시지·인용·이미지·중지·재시도·기록 지우기 | 사령관 메시지·인용·이미지·중지·재시도·기록 지우기 | 1:1·그룹, 대상·모델·노력 선택, 스트리밍·재접속, 도구·서식·첨부 뷰어, 초안과 키보드 |
| 확인 필요, 요청과 승인, 지휘 보드 | `C/mobile-attention-screen.tsx`, `C/mobile-request-banner.tsx`, `F/workspace/client/command-board` | 확인 필요 목록·질문·승인 | 확인 필요 목록·질문·승인 | 소유자별 질문·권한·컴퓨터 사용 요청, 만료·취소, 보드에서 해당 목표 상세로 이동 |
| 검색·보관함·더보기와 도구 | `C/mobile-search-screen.tsx`, `C/mobile-archive-screen.tsx`, `C/mobile-tools.tsx` | 검색·보관함·더보기 | 검색·보관함·더보기 | 검색 범위, 완료·보관·복원, 표시 가능한 도구·상세 창과 돌아가기 |
| 설정·사용량·도움말·버전 | `C/mobile-settings-page.tsx`, `C/mobile-update-sheet.tsx`, `F/quota/client/mobile-settings.tsx` | 설정·사용량·모델·연결·새 기능·도움말·버전 조회 | 설정·사용량·모델·연결·새 기능·도움말·버전 조회 | 기기 외관과 서버 설정 분리, 한국어·영어, 글자 크기·동작 줄이기, 모델·연결·실험·업데이트 |
| 화면 이동 및 수명 주기 | `C/mobile-shell.tsx`, `C/mobile-back.ts`, `C/mobile-fold-layout.ts`, `M/App.tsx` | 홈·드로어·가장자리 복귀·분할 | 홈·드로어·예측 뒤로 가기·분할 | 실제 대화 본문·입력 연동 후 복귀, 딥링크, 백그라운드 복귀, 오프라인·접근성 |
| 몽글이 실시간 3D 아바타 | `F/workspace/client/components/mongle-avatar.tsx` | 공통 몽글이 렌더러 | 공통 몽글이 렌더러 | 웹과 두 앱에서 역할·표정·동작을 같은 모듈로 재현하되 화면 트리와 빌드는 공유하지 않는다. |
| 더 월드 | `F/the-world` | 제외 | 제외 | 모바일에만 이식하지 않는다. 웹·데스크톱의 제공 여부는 바꾸지 않는다. |

## 통합 검증과 배포 전환

- 두 앱을 같은 리비전에서 빌드한다. 격리 콘솔에서 같은 합성 데이터와 조작으로 기존판과 비교한다. 연결 전후, 잘못된 핀·세션 만료, 빈 결과·실패 복구, 읽기 전용 접근, 앱 복귀는 성공 화면만으로 대체하지 않는다.
- 목표 생성 후 설명 저장에 실패하면 소유자와 작전 구역을 바꾸지 않고 같은 목표에 다시 저장해야 한다. 기억 검토는 대화 초안에만 추가하며 자동 전송하지 않는다. 이미지 첨부는 전송 실패·재시도, 콘솔 전환 후 미리보기 격리를 확인한다.
- 프로필 외형 편집, 기억 직접 정리, 루틴 실시간 구독, 모델 로그인·예산 변경·업데이트 설치는 위 조회·편집 경로에 포함되지 않는다. 목표 후속 후보 처리와 그룹별 첨부 동등성도 별도로 대조한다.
- 독립 프로젝트의 컴파일 성공은 앱 식별자·서명·버전·저장 정보 이전·롤백이나 출시 준비가 끝났다는 뜻이 아니다.
