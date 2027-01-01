---
branch: fix/desktop-improvements-17
---

### fleet-desktop
#### Changed
- Open the Console window at a comfortable default size centered on screen for first-time launches while preserving remembered positions and sizes.
  ko: 처음 실행할 때 콘솔 창이 화면 가운데에 보기 편한 기본 크기로 열리며, 옮기거나 조절한 자리와 크기는 그대로 기억합니다.
- Reopen the Console window on the monitor where it was last placed when activated from the Dock or tray, while opening from the Admiral still uses the Admiral's monitor.
  ko: Dock이나 트레이로 콘솔을 다시 열 때는 마지막에 둔 모니터에서 열리고, 제독을 눌러 열 때는 그 제독이 있는 모니터에서 열립니다.
- Speed up first-run Node extraction on Windows by using the built-in `tar.exe` with safe fallback.
  ko: Windows 첫 실행 시 내장 `tar.exe`를 우선 사용해 Node 압축 해제 시간을 크게 줄였습니다.

#### Fixed
- Route reload, zoom, find, address bar, new tab, and close tab shortcuts to the active Fleet Browser window on macOS and Windows without interrupting agent-controlled tabs or Console shortcuts.
  ko: 플릿 브라우저 창이 앞에 있을 때 새로고침·확대·축소·찾기·주소창·새 탭·탭 닫기 단축키가 에이전트 조작 탭이나 콘솔 단축키를 방해하지 않고 브라우저에 적용됩니다.
- Prevent pressing Escape in the Console window from closing the window while keeping Escape working for quick input, the planning deck, and open popups.
  ko: 콘솔 창에서 Esc를 눌러도 창이 닫히지 않으며, 퀵 입력·작전 입안·열린 팝업을 닫는 Esc는 그대로 동작합니다.
- Restore macOS Minimize (`Cmd+M`) and Hide (`Cmd+H`) menu actions and shortcuts.
  ko: macOS에서 창 최소화(`Cmd+M`)와 앱 가리기(`Cmd+H`) 메뉴 및 단축키가 정상 동작합니다.
- Keep desktop Commodores and TaskForces from covering or intercepting clicks on the Console window and Flow popup by stepping overlapping characters aside and restoring them when space clears.
  ko: 바탕화면에 꺼낸 사령관과 단체방이 콘솔 창이나 플로우를 가리거나 클릭을 가로채지 않도록 겹치는 캐릭터만 비켜 서고, 자리가 비면 원래 자리로 돌아옵니다.
- Return the Admiral to its previous monitor automatically when a disconnected monitor is reconnected on macOS.
  ko: macOS에서 분리했던 모니터를 다시 연결하면 제독이 원래 있던 모니터로 자동 복귀합니다.
- Lower idle CPU usage in Still companion motion mode while preserving breathing, eye blinking, and 60fps smooth motion.
  ko: 컴패니언 「가만히」 모드에서 숨쉬기와 눈 깜빡임, 「부드럽게 움직이기」 60fps 동작을 유지하면서 유휴 CPU 사용량을 줄였습니다.
- Prevent maximized normal windows from hiding the Admiral when Windows taskbar auto-hide is enabled, while continuing to hide for true full-screen apps.
  ko: Windows 작업 표시줄 자동 숨김 상태에서 보통 창을 최대화해도 제독이 숨지 않으며, 진짜 전체 화면 앱에서는 기존처럼 숨습니다.
- Widen draggable top-bar space in Windows Fleet Browser windows and remember browser window position and size across reopen and restart.
  ko: Windows 플릿 브라우저 창 윗줄의 끌기 영역을 넓히고, 브라우저 창의 자리와 크기를 닫고 다시 열거나 재시작해도 기억합니다.
- Prewarm the companion renderer during startup so the Admiral appears promptly on the first Console close after install.
  ko: 시작 시 컴패니언 렌더러를 미리 준비해 설치 뒤 콘솔을 처음 닫을 때도 제독이 빠르게 나타납니다.
- Localize Console startup wait messages to match the display language and show clear feedback when checking for updates from the tray while the Console window is closed.
  ko: 콘솔 시작 대기 문구를 화면 언어에 맞춰 표시하고, 콘솔 창이 닫힌 상태에서 트레이의 「업데이트 확인」을 눌러도 결과를 바로 확인할 수 있습니다.

### fleet-console
#### Fixed
- Fix slow post-crash quit delays caused by broken stdio pipes when Desktop adopts an existing Console server, and defer heavy unused startup imports to speed up cold starts.
  ko: 비정상 종료 뒤 재실행한 앱에서 깨진 표준 출력 파이프로 종료가 지연되던 문제를 해결하고, 시작 시 쓰지 않는 무거운 모듈 로딩을 지연해 콜드 스타트를 단축했습니다.
- Fix horizontal overflow in the Add Machine dialog on narrow Console windows.
  ko: 좁은 콘솔 창에서 「머신 추가」 대화 상자가 가로로 넘치던 문제를 수정했습니다.
