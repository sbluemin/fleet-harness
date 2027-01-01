---
branch: fix/desktop-polish-9
---

### fleet-desktop
#### Fixed
- Long message bubbles in desktop quick input now expand on hover when the Console window is open.
  ko: 콘솔 창이 열린 상태에서 띄운 바탕화면 퀵 입력의 긴 말풍선에 마우스를 올리면 정상적으로 펼쳐집니다.
- Pressing Ctrl+K in Windows quick input now displays the search modal visibly whether Console is open or closed.
  ko: Windows 퀵 입력에서 Ctrl+K를 누르면 콘솔 창 열림 여부와 관계없이 검색창이 정상적으로 표시됩니다.
- Windows Commodore quick input no longer clips the CLI login banner at the top, and bottom-right quick input at 100% display scale no longer stays invisible while accepting keyboard input.
  ko: Windows 사령관 퀵 입력 상단의 CLI 로그인 안내 배너가 잘리지 않으며, 100% 배율 오른쪽 아래 구석에서 퀵 입력이 보이지 않은 채 키만 입력되는 문제를 고쳤습니다.
- Unplugging a secondary display on macOS now keeps Admiral's operation button attached to Admiral instead of leaving it detached.
  ko: macOS에서 보조 모니터를 해제해도 제독의 작전 단추가 제독과 떨어져 남지 않습니다.
- Switching companion size to Large now spaces automatically placed characters and Group Rooms apart without moving characters you dragged manually.
  ko: 바탕화면 캐릭터 크기를 크게로 바꿀 때 자동 배치된 캐릭터와 단체방이 겹치지 않도록 간격을 조정하며, 직접 끌어 놓은 캐릭터 위치는 그대로 유지합니다.
- Empty space to the left of a level-3 Little Comet companion accessory no longer blocks clicks to windows behind it, and the Group Room right-click menu shadow no longer clips or shows rectangular gaps.
  ko: 3레벨 꼬마 혜성 왼쪽 빈 영역이 뒤 창의 클릭을 막던 문제와 단체방 우클릭 메뉴 그림자의 사각 구멍·잘림 현상을 고쳤습니다.

### fleet-console
#### Fixed
- Hovering a Commodore entity card now shows the Commodore's name instead of an internal ID.
  ko: 사령관 엔티티 카드에 마우스를 올렸을 때 내부 식별자 대신 사령관 이름이 표시됩니다.
