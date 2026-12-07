---
branch: feat/the-world
---

### fleet-console

#### Added
- Filter villages with pending approvals directly from The World's tactical map, and search shared districts with live match counts.
  ko: 더 월드 전술 지도에서 승인 대기 마을을 바로 필터링하고, 일치 건수와 함께 공유 구역을 검색할 수 있습니다.
- Open the Fleet Trophy Hall directly from the HUD or quick-travel picker, search completed objectives, pull requests, sealed evidence, and follow-ups by keyword, and see clearer pull request status breakdowns and reasons.
  ko: HUD와 빠른 이동에서 함대 전과관을 바로 열고 완료 목표·PR·봉인 결과물·후속 안건을 키워드로 검색하며, PR 상태별 요약과 조회 실패 사유를 더 명확히 확인할 수 있습니다.

#### Changed
- Prioritize recent and attention-needed targets in The World's `@mention` picker with `Tab` scope cycling, and refine village flowerbeds, winter tree canopy snow, brass plaque trophy monuments with warm night uplighting, and clearer sightlines around appearance and monument areas.
  ko: 더 월드 `@mention` 선택기에서 최근 대화·확인 필요 대상을 우선 표시하고 `Tab`으로 검색 범위를 전환할 수 있으며, 마을 화단·겨울 나무 수관 눈·야간 조명을 갖춘 황동 명판 전과 기념비와 외형·기념비 주변 시야를 다듬었습니다.
- Speed up entering, navigating, and resizing The World by reducing initial scene rebuilds, idle overhead, and frame-to-frame occlusion work.
  ko: 초기 장면 재구성과 유휴 부하, 프레임당 시야 가림 계산을 줄여 더 월드 진입·이동·창 크기 조절이 더 부드럽게 동작합니다.

#### Fixed
- Fix cold-entry spawn camera framing, WebGL blank flashes during window resize, Gazette and War Room bottom spacing, and Trophy Hall count and icon mismatches in The World.
  ko: 더 월드의 첫 진입 스폰 카메라 구도, 창 크기 조절 시 WebGL 화면 깜빡임, 관보·상황실 하단 여백, 전과관 카운트·아이콘 불일치를 수정했습니다.
