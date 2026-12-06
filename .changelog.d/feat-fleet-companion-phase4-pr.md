---
branch: feat/fleet-companion-phase4-pr
---

### fleet-desktop
#### Added
- Open the Desktop Companion Attention Queue (`Alt+Shift+A` or from the menu) to work through pending questions, approvals, and handoff reviews across local, remote, and WSL consoles in one place.
  ko: 데스크톱 컴패니언 통합 결재함(`Alt+Shift+A` 또는 메뉴)을 열어 로컬·원격·WSL 콘솔의 대기 중인 질문, 승인, 핸드오프 검토를 한곳에서 순서대로 처리할 수 있습니다.
- Customize how Desktop Companion characters stroll along screen edges, interact with one another, yield to the cursor, and leave bottom input space from the companion menu, plus jump straight to enabling it from an interactive feature introduction card.
  ko: 컴패니언 메뉴에서 화면 가장자리 산책, 사령관 간 상호작용, 커서 비켜주기, 하단 입력줄 안전 여백 옵션을 조정할 수 있으며, 인터랙티브 새 기능 소개 카드에서 바로 설정을 켤 수 있습니다.
- Click attention badges directly to answer questions or inspect blocked objectives, steer or interrupt objectives and consult inside the companion drawer, search the commodore switcher, and start a new objective or recover an errored commodore from companion chat.
  ko: 확인 대기 배지를 직접 클릭해 질문에 바로 답하거나 중단된 목표를 확인할 수 있으며, 컴패니언 드로어에서 목표 조향·중단·상담과 사령관 검색, 새 목표 시작 및 오류 복구를 수행할 수 있습니다.

#### Changed
- Distinguish question, permission, handoff, and error badges with distinct icons, show subtle remote-server indicators and selection rings, and keep inactive remote and WSL consoles updating in the background with gentler idle animation.
  ko: 질문·승인·핸드오프·오류 배지를 서로 다른 기호로 구분하고 원격 서버 표식과 선택 링을 추가했으며, 비활성 원격·WSL 콘솔 상태도 백그라운드에서 계속 반영하면서 유휴 움직임을 한층 차분하게 다듬었습니다.

#### Fixed
- Sync Console language changes immediately with native Desktop menus, restore the main window when disabling Desktop Companion or turning off The World while hidden, and prevent clipped multi-approval banners, stale nameplates, and macOS hover stalls.
  ko: 콘솔 언어 변경을 네이티브 데스크톱 메뉴에 즉시 동기화하고, 창이 숨겨진 상태에서 컴패니언이나 더 월드를 끌 때 메인 창을 복원하며, 다건 승인 배너 잘림·이름표 잔류·macOS 호버 멈춤 현상을 수정했습니다.
