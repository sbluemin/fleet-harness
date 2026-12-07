---
branch: feat/companion-phase6-pr
---

### fleet-desktop

#### Added
- Play brief, silent Desktop Companion character reactions for command events such as completed or held objectives, with a context menu option to toggle them.
  ko: 목표 완료·보류 같은 지휘 이벤트에 맞춰 데스크톱 컴패니언 캐릭터가 짧은 무음 리액션을 보여주며, 우클릭 메뉴에서 켜고 끌 수 있습니다.
- Search messages inline with `Cmd/Ctrl+F` in Desktop Companion chat, manage objective titles, archives, hand-offs, criteria notes, and follow-ups, and copy or load large shared files in chunks.
  ko: 데스크톱 컴패니언 채팅에서 `Cmd/Ctrl+F`로 대화를 바로 검색하고 목표 제목·보관·인계·기준 메모·후속 작업을 관리할 수 있으며, 큰 공유 파일의 이어 읽기와 전체 복사를 지원합니다.

#### Changed
- Unify Desktop Companion chat with the shared Console conversation layout, right-side context rail, and header profile popover across Commodore, Objective, and Taskforce rooms.
  ko: 데스크톱 컴패니언 채팅을 사령관·목표·단체방 전반에서 콘솔 공용 대화 본문, 우측 컨텍스트 레일, 상단 프로필 팝오버 구성으로 통일했습니다.
- Keep roaming Desktop Companion characters spaced without overlap, guide small groups on ultrawide displays toward nearby companions during long idle periods, and precompile shaders asynchronously when the overlay opens.
  ko: 데스크톱 컴패니언 산책 캐릭터가 서로 겹치지 않게 간격을 유지하고, 초광폭 화면에서 소인원이 오래 비활성일 때 이웃 곁으로 자연스럽게 합류하며, 오버레이 첫 진입 시 셰이더를 비동기로 선컴파일합니다.
- Place Taskforce overlay alerts under the Layout & display submenu and show a clearer battery saver hint while honoring manual motion changes.
  ko: 우클릭 메뉴의 단체방 오버레이 알림을 배치·표시 서브메뉴로 옮기고, 배터리 절전 중 안내와 수동 움직임 강도 전환이 함께 반영되도록 개선했습니다.

#### Fixed
- Restore focus to the previous foreground app when closing Desktop Companion chat on macOS, and auto-hide the overlay behind fullscreen apps on Windows.
  ko: macOS에서 데스크톱 컴패니언 채팅을 닫을 때 직전 전면 앱으로 포커스가 돌아오도록 고치고, Windows에서 전체화면 앱 위 오버레이 자동 숨김이 실제로 동작하도록 수정했습니다.
- Fix Desktop Companion context submenu alignment, hover/click selection, and `Escape` dismissal, eliminate calm roaming frame spikes, refresh chat state after hide-and-show, load Taskforce rooms in the quick switcher, and save The World before enabling Companion in one-click setup.
  ko: 데스크톱 컴패니언 우클릭 서브메뉴의 위치·호버·클릭·`Escape` 닫기를 바로잡고, 차분한 산책 주기의 프레임 튐을 없앴으며, 창 숨김 후 재표시 재동기화, 빠른 전환기 단체방 수화, 원클릭 설정의 순차 저장을 고쳤습니다.
