---
branch: feat/board-roundtrip-pr
---

### fleet-console
#### Changed
- Keep Objectives board filters, search, collapsed lanes, selected card, and scroll position when jumping into a conversation, and return in one click with a top return chip or open the Commodore chat directly from a card detail sheet.
  ko: 목표 보드에서 대화로 이동했다가 돌아와도 필터·검색·접힌 레인·선택한 카드·스크롤 위치가 그대로 유지되며, 상단 복귀 칩으로 한 번에 돌아오거나 카드 상세 시트에서 사령관 대화로 바로 갈 수 있습니다.
- Give objective titles more horizontal room in the sidebar by shortening due dates to month/day and not reserving empty hover-action space while idle.
  ko: 사이드바에서 평시 비어 있던 호버 단추 자리를 회수하고 기한을 월/일 형식으로 통일해 목표 제목이 더 넓게 보이도록 개선했습니다.
#### Fixed
- Opening "View all in Objectives" from the Commodore right rail no longer overwrites the board with a single-Commodore filter, and opening a not-yet-started objective no longer highlights the Commodore header as selected while restoring the Commodore switcher chip.
  ko: 사령관 우측 레일의 '전체 목표 보기'가 단일 사령관 필터로 덮어쓰던 문제와, 시작 전 목표에 들어갔을 때 좌측 사령관 헤더가 잘못 선택 표시되고 상단 사령관 전환 칩이 빠지던 문제를 고쳤습니다.
