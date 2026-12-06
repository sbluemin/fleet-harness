---
branch: feat/fleet-companion-pr-1206
---

### fleet-desktop
#### Added
- Enter Desktop Companion automatically when closing the main window while enabled, toggle or temporarily hide companions from the tray, menu, or a customizable global shortcut (`Alt+Shift+M` by default), and gather or reset their screen positions across multiple monitors.
  ko: 데스크톱 컴패니언이 켜져 있을 때 메인 창을 닫으면 자동으로 컴패니언 모드로 전환되며, 트레이·앱 메뉴·설정 가능한 전역 단축키(기본 `Alt+Shift+M`)로 켜고 끄거나 잠시 숨기고, 멀티모니터에서 위치를 모으거나 초기화할 수 있습니다.
- Review objectives, sealed evidence, follow-up handoffs, inline criteria approvals, and pending tool permission prompts directly inside Desktop Companion chat, across local, remote, and WSL consoles together.
  ko: 로컬·원격·WSL 콘솔을 통합해 데스크톱 컴패니언 채팅 안에서 목표, 밀봉 증거, 후속 인계, 인라인 기준 승인, 도구 실행 권한 요청까지 바로 확인하고 처리할 수 있습니다.
- Spot commodores needing attention from desktop badges, hover nameplates, and an attention-first switcher with keyboard cycling, and jump directly to their conversation or main window.
  ko: 바탕화면 주의·오류 배지, 호버 이름표, 주의 우선 스위처와 키보드 순환으로 확인이 필요한 사령관을 바로 찾아 대화하거나 메인 창으로 이동할 수 있습니다.
#### Changed
- Reduce idle rendering and background power usage in Desktop Companion, preserve dragged character positions across restarts and display resizes, and sync chat theme and window focus cleanly on macOS and Windows.
  ko: 데스크톱 컴패니언의 유휴 렌더링과 백그라운드 전력 소모를 줄이고, 재시작·화면 크기 변경 후에도 캐릭터 배치를 유지하며, macOS·Windows에서 채팅 테마와 창 포커스가 자연스럽게 이어지도록 개선했습니다.
#### Fixed
- Disable Desktop Companion immediately when The World experiment is turned off at runtime, and keep macOS focus, clipboard copy, and Windows shutdown clean while companion overlays are active.
  ko: 런타임에서 더 월드 실험 기능을 끄면 데스크톱 컴패니언이 즉시 해제되도록 수정하고, 오버레이가 켜진 상태에서도 macOS 포커스·클립보드 복사와 Windows 종료가 매끄럽게 동작하도록 고쳤습니다.
