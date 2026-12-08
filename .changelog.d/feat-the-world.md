---
branch: feat/the-world
---

### fleet-console

#### Changed
- Present the Console sidebar as a floating translucent glass sheet over the full-bleed 3D scene in The World, adapting across day, dusk, and night skies while restoring the docked sidebar on exit.
  ko: 더 월드에서 콘솔 사이드바를 3D 장면 위 플로팅 반투명 글래스 시트로 표시해 낮·노을·밤 하늘에 맞춰 조화시키고, 퇴장 시 원래 도킹 사이드바로 복원합니다.

#### Fixed
- Keep `Cmd+K` search navigation inside The World when selecting a Commodore or objective while The World is open.
  ko: 더 월드가 열린 상태에서 `Cmd+K` 검색으로 사령관이나 목표를 선택할 때 더 월드 안에서 이동하도록 수정했습니다.

#### Removed
- Remove the `G` quick-jump popover in The World now that the floating sidebar and `Cmd+K` palette handle navigation directly.
  ko: 플로팅 사이드바와 `Cmd+K` 팔레트로 바로 이동할 수 있으므로 더 월드의 `G` 빠른 이동 팝오버를 제거했습니다.
