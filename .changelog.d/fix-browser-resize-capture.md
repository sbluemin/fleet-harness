---
branch: fix/browser-resize-capture
---

### fleet-console
#### Added
- Set `prefers-reduced-motion` per tab or space with Fleet Browser `resize_window` while keeping existing size and color scheme settings.
  ko: Fleet Browser `resize_window`에서 기존 크기와 색상 설정을 유지한 채 탭 또는 스페이스별로 `prefers-reduced-motion`을 설정할 수 있습니다.

### fleet-desktop
#### Fixed
- Keep coordinate clicks accurate on scaled Fleet Browser tabs during screen recording.
  ko: 화면 녹화 중 배율이 적용된 Fleet Browser 탭에서도 좌표 클릭이 정확한 위치에 전달되도록 수정했습니다.
