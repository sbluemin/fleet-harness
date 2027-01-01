---
branch: fix/desk-side-panes
---

### fleet-desktop
#### Fixed
- Keep the Help submenu and app menu unclipped and clickable when opened from the left desktop pane, including when dragged to its avatar-only compact width.
  ko: 바탕화면 왼쪽 칸에서 앰블럼 메뉴와 도움말 펼침이 잘리지 않고 눌리게 고쳤습니다.
#### Changed
- Allow dragging the left desktop pane down to the same avatar-only compact column as the Console window.
  ko: 바탕화면 왼쪽 칸도 콘솔 창처럼 끌어 아바타만 남는 최소 크기로 줄일 수 있습니다.
- Dock the left and right desktop panes flush against their outer screen edges with squared outer corners, keeping rounded inner corners and the 10px top/bottom margin.
  ko: 바탕화면 좌우 칸이 나오는 쪽 화면 끝에 틈 없이 붙고 안쪽 모서리만 둥글게 유지하며 위아래 10px 여백을 남깁니다.
