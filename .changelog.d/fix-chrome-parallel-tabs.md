---
branch: fix/chrome-parallel-tabs
---

### fleet-desktop
#### Fixed
- Subagents working in separate Chrome tabs for the same Commander no longer interrupt each other. Update Fleet Chrome in **Settings > Browser** to get this fix.
  ko: 같은 지휘관의 보조 에이전트들이 Chrome 탭을 나눠 쓸 때 서로의 작업을 끊던 문제를 고쳤습니다. **설정 → 브라우저**에서 플릿 크롬을 업데이트하면 적용됩니다.

### fleet-console
#### Fixed
- Chrome screenshots taken in a batch are now saved as files, so agents no longer hit the output limit.
  ko: 에이전트가 Chrome 작업을 한꺼번에 실행하며 찍은 스크린샷도 파일로 저장되어, 출력 한도를 넘지 않습니다.
