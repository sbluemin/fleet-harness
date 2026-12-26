---
branch: fix/chrome-ab23
---

### fleet-console
#### Added
- Update Fleet Chrome to 0.1.11 to record a background tab without switching tabs, including animations that pause when hidden. Screenshots can omit Fleet controls.
  ko: Fleet Chrome을 0.1.11로 업데이트하면 현재 탭을 유지한 채 숨은 탭에서 멈추는 애니메이션까지 녹화할 수 있습니다. 화면을 캡처할 때 조작 표시를 뺄 수도 있습니다.
#### Fixed
- Chrome captures now match the selected area at different zoom levels. Moving an entire tab group to another window preserves agent access.
  ko: Chrome 확대율을 바꿔도 선택한 영역이 정확히 캡처됩니다. 탭 그룹 전체를 다른 창으로 옮겨도 에이전트가 계속 작업할 수 있습니다.
