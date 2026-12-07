---
branch: feat/companion-phase5-canary
---

### fleet-desktop

#### Added
- Follow and message Taskforce group rooms directly from Desktop Companion chat and its quick switcher, with live updates and optional overlay indicators.
  ko: 데스크톱 컴패니언 채팅과 빠른 전환기에서 태스크포스 단체방을 바로 확인하고 대화할 수 있으며, 실시간 갱신과 선택형 오버레이 표시를 지원합니다.
- Switch a commodore's model and reasoning effort or inspect, toggle, and run routines right from Desktop Companion chat.
  ko: 데스크톱 컴패니언 채팅 안에서 사령관의 모델과 추론 강도를 바꾸고, 루틴 목록을 확인·전환·즉시 실행할 수 있습니다.
- Request plans, review or edit briefs and success criteria, and preview shared Markdown files inline inside the Desktop Companion objective drawer.
  ko: 데스크톱 컴패니언 목표 드로어에서 계획 요청, 브리프와 성공 기준 확인·편집, 공유 마크다운 파일 인라인 미리보기를 바로 처리할 수 있습니다.
- Automatically pause Desktop Companion animation while locked or asleep, hide the overlay over fullscreen apps, switch to calm mode on battery power, and enable Desktop Companion together with The World in one click.
  ko: 화면 잠금·절전 시 컴패니언 애니메이션을 자동으로 멈추고, 전체화면 앱 위 자동 숨김과 배터리 절전 모드를 설정할 수 있으며, 더 월드와 컴패니언을 한 번에 켤 수 있습니다.

#### Changed
- Open the Desktop Companion Attention Queue immediately on first launch with errored commodores, held objectives, and server labels grouped together, and triage items faster using keyboard shortcuts.
  ko: 데스크톱 컴패니언 통합 결재함이 처음 열 때도 바로 표시되며, 오류 사령관·보류 목표·서버 라벨을 한곳에 모아 키보드 단축키로 빠르게 일괄 처리할 수 있습니다.
- Organize the Desktop Companion context menu into movement and display submenus with direct multi-monitor switching, while keeping roaming characters from overlapping and preserving their working poses and remote or WSL badges.
  ko: 데스크톱 컴패니언 우클릭 메뉴를 움직임·동작과 배치·모니터 하위 메뉴로 정리해 멀티모니터를 바로 전환할 수 있으며, 자율 산책 캐릭터의 겹침을 방지하고 작업 중 포즈와 원격·WSL 표식을 안정적으로 유지합니다.

#### Fixed
- Show managed WSL consoles in Desktop Companion automatically when they start without restarting Fleet Desktop, and label their characters and attention items consistently as WSL.
  ko: 관리 WSL 콘솔이 시작되면 Fleet Desktop을 재기동하지 않아도 데스크톱 컴패니언에 자동 반영되며, 캐릭터 표식과 통합 결재함 라벨이 WSL로 일관되게 표시됩니다.
- Persist consultation replies sent from the objective drawer, deduplicate error banners, relax dialog always-on-top locking on Windows, and preserve pinned placement and smooth animation across resizes and calm mode.
  ko: 목표 드로어 상담 답변 영속화, 중복 오류 배너 정리, Windows 네이티브 대화상자 최상위 고정 완화, 고정 배치 유지 및 창 크기 변경·절전 모드 애니메이션 정합성을 수정했습니다.
