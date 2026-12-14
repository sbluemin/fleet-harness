# Fleet 모바일 네이티브 앱

이 디렉터리의 `ios/`(SwiftUI)와 `android/`(Kotlin · Jetpack Compose)는 **콘솔에 연결해 사령관을 읽는 개발용 앱**이다. 기존 배포판을 대체하지 않는다. 각 하위 디렉터리만 복사해 빌드할 수 있어야 한다. Node, pnpm, Expo, React Native, WebView, `fleet-screen`, 콘솔 웹 번들, 실행 중인 서버는 빌드 입력이 아니다. 실행 중에는 콘솔의 HTTPS API만 사용한다.

## 따로 빌드하기

- **iOS:** `ios/`에서 Xcode로 `FleetNative.xcodeproj`를 열고 iOS 17 이상 시뮬레이터를 선택한다. 명령행에서는 아래처럼 시뮬레이터용 앱을 빌드한다. 테스트는 본인이 만든 시뮬레이터의 `id=<UDID>`를 목적지로 지정하고 `build` 대신 `test`를 사용한다.

  ```sh
  xcodebuild -project FleetNative.xcodeproj -scheme FleetNative -configuration Debug \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
  ```

- **Android:** `android/`에서 [로컬 SDK와 Gradle을 준비](android/README.md)한 뒤 `gradle :app:testDebugUnitTest :app:assembleDebug`를 실행한다. API 26 이상 전용 AVD에 `app/build/outputs/apk/debug/app-debug.apk`를 설치한다. 상위 Expo 프로젝트에서 생성한 Gradle 래퍼를 사용하지 않는다.

## 연결 경계

1. 기존 앱의 딥링크를 가로채지 않도록 별도 앱 ID를 사용한다. 콘솔에서 발급한 **전체 제어** 일회용 `fleet://join` 링크를 앱의 보안 입력란에 붙여넣고 **연결**을 누른다. 현재 목록 API는 POST이므로 모니터링 권한으로는 거절된다. 세션은 메모리에만 유지한다. 연결 해제는 로컬 세션을 지우며 콘솔의 페어링 등록을 삭제하지는 않는다. 새로 연결할 때는 새 링크가 필요하다. 링크와 그 안의 토큰·지문, 요청 헤더, 쿠키는 로그나 캡처에 남기지 않는다.
2. 링크의 HTTPS 원점에만 연결한다. 요청을 보내기 전에 TLS 1.2 이상, 유효 기간, 비 CA 리프, 정확한 DNS/IP SAN, 리프 DER의 SHA-256 지문을 검사한다. 인증서가 바뀌면 새 링크가 필요하다. HTTP 전환, 다른 원점으로 이동, 리디렉션, 신뢰 우회는 허용하지 않는다.
3. `POST /api/v1/join`의 `token`과 `device`로 인증한다. 세션은 원점과 포트에 묶고 `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`를 검증한다. 기존 앱 저장소에서 키나 세션을 읽지 않는다.
4. 같은 원점에서 `POST /api/v1/commodore/list`에 `{}`를 보낸다. `commodores`의 `commodoreId`가 식별자이고 `label`이 표시 이름이다. 응답에 함께 오는 다른 종류의 행을 사령관으로 간주하지 않는다. 목록이 비어 있는 상태와 통신 실패를 구별한다. 조회만으로 대화나 에이전트를 시작하지 않는다.

## 기능 대조표

기준은 전환 전 `6272638ac`이다. 아래 경로는 해당 커밋의 `runtime/` 기준으로, `M`은 `fleet-mobile`, `C`는 `fleet-screen/core/client/src/chrome/mobile`, `F`는 `fleet-screen/features`다. 파일이 이동하거나 사라져도 `git show 6272638ac:runtime/<경로>`로 대조할 수 있다. 두 플랫폼에서 각각 동작을 확인하기 전까지 부분 구현은 동등한 것으로 보지 않는다.

| 기존 사용자 동작 | 기준 코드 | iOS | Android | 전환 전 남은 확인 |
| --- | --- | --- | --- | --- |
| 연결 링크로 페어링, 오류 후 다시 시도 | `M/App.tsx`, `M/modules/fleet-console-view`, `C/mobile-consoles.tsx` | 링크 연결 | 링크 연결 | QR 스캔·취소, 권한 거절, 만료·재발급, 외부 링크 냉간/웜 시작, 접근 등급별 동작 |
| 여러 콘솔 저장·전환·이름 변경·닫기·다시 열기·잊기 | `M/web/server-runtime.ts`, `M/TRANSPORT_BLOCKERS.md` | 단일 연결 | 단일 연결 | 안전한 영속화, 기기 해제와 로컬 삭제 구분, 재실행·네트워크 복구, 서버별 상태·쿠키 격리 |
| 홈에서 사령관과 활동 확인 | `C/mobile-home.tsx`, `F/commodore/client/commodore-list.ts` | 목록 조회 | 목록 조회 | 사령관 선택·생성·정렬, 섹션·TF, 최근 대화·목표·대기 표시, 실시간 갱신 |
| 사령관 대화·프로필·기억·루틴·작전 구역과 TF 대화 | `F/commodore/client/commodore-mobile.tsx`, `commodore-mobile-memory.tsx`, `taskforce/taskforce.tsx`, `C/mobile-folder-sheet.tsx` | 미이식 | 미이식 | 대화 전환과 복귀, 폴더 신뢰 동의, 구성원·작전 구역별 권한과 상태 보존 |
| 목표·지휘관·대원 조회 및 진행 | `F/objectives/client/mobile.tsx`, `C/mobile-commander-sheet.tsx`, `C/mobile-objective-menu.tsx` | 미이식 | 미이식 | 생성·계획·개시·지시·중지, 미션과 기준, 결정·결과·인계·연장·후속·보관 |
| 대화 읽기·입력·첨부·중지·재시도 | `C/mobile-session-view.tsx`, `F/execution/client/agent`, `F/workspace/client/conversation` | 미이식 | 미이식 | 1:1·그룹, 대상·모델·노력 선택, 스트리밍·재접속, 도구·서식·첨부 뷰어, 초안과 키보드 |
| 확인 필요, 요청과 승인, 지휘 보드 | `C/mobile-attention-screen.tsx`, `C/mobile-request-banner.tsx`, `F/workspace/client/command-board` | 미이식 | 미이식 | 소유자별 질문·권한·컴퓨터 사용 요청, 만료·취소, 보드에서 해당 대화로 이동 |
| 검색·보관함·더보기와 도구 | `C/mobile-search-screen.tsx`, `C/mobile-archive-screen.tsx`, `C/mobile-tools.tsx` | 미이식 | 미이식 | 검색 범위, 완료·보관·복원, 표시 가능한 도구·상세 창과 돌아가기 |
| 설정·사용량·도움말·버전 | `C/mobile-settings-page.tsx`, `C/mobile-update-sheet.tsx`, `F/quota/client/mobile-settings.tsx` | 미이식 | 미이식 | 기기 외관과 서버 설정 분리, 한국어·영어, 글자 크기·동작 줄이기, 모델·연결·실험·업데이트 |
| 화면 이동 및 수명 주기 | `C/mobile-shell.tsx`, `C/mobile-back.ts`, `C/mobile-fold-layout.ts`, `M/App.tsx` | 기본 화면 | 기본 화면 | 뒤로 가기·시트·딥링크·분할 화면, 백그라운드 복귀, 오프라인·접근성 |
| 몽글이 실시간 3D 아바타 | `F/workspace/client/components/mongle-avatar.tsx` | 후속 | 후속 | 웹과 두 앱에서 역할·표정·동작을 같은 모듈로 재현하되 화면 트리와 빌드는 공유하지 않는다. |
| 더 월드 | `F/the-world` | 제외 | 제외 | 모바일에만 이식하지 않는다. 웹·데스크톱의 제공 여부는 바꾸지 않는다. |

## 빌드와 배포 전환 순서

- **현재:** 기존 `fleet-mobile/package.json`의 `web:build`는 `web/main.ts`에서 `@fleet-console/screen`의 `mountScreen`과 폰 전용 슬롯을 조립하고 Vite로 `dist/console`을 만든다. Android 빌드와 iOS 자산 준비 단계가 이 번들을 검사해 앱에 넣는다. Expo의 `prebuild --clean` 대상은 `fleet-mobile/android/`, `fleet-mobile/ios/`다. 이 디렉터리 아래 두 프로젝트를 그 위치로 옮기지 않는다.
- **기능 이식:** 각 행을 같은 합성 데이터와 같은 조작으로 기존판과 두 앱에서 비교한다. 연결 전후, 잘못된 핀·세션 만료, 빈 결과·실패 복구, 읽기 전용 접근, 앱 복귀는 성공 화면만으로 대체하지 않는다. 현재 배포 앱과 자격 증명 저장소는 유지한다.
- **전환:** 기능 동등성과 마이그레이션·롤백을 확인한 뒤 별도 변경에서 독립 빌드 검사, 앱 식별자·서명·버전·배포 대상을 전환한다. `.github/workflows/mobile-ios-verify.yml`, `mobile-release.yml`과 기존 `DISTRIBUTION.md`는 아직 Expo 경로를 사용한다. 이 단계에서는 출시하지 않는다.
- **제거:** 기존 검증·배포 작업이 더 이상 모바일 화면 번들과 슬롯을 소비하지 않음을 먼저 입증한다. 그 뒤 별도 변경으로 `fleet-screen`의 모바일 전용 코드와 더 이상 쓰지 않는 셸을 정리한다. 콘솔 화면을 앱에 복사해 고정하거나 원격 웹 화면으로 대체하지 않는다.
