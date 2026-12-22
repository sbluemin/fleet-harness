---
branch: fix/chrome-element-wait
---

### fleet-console
#### Fixed
- Agents using Fleet Chrome no longer treat a hidden element as ready, or keep waiting for text already shown in a long section.
  ko: 플릿 크롬을 쓰는 에이전트가 아직 숨은 요소를 나타난 것으로 판단하거나, 긴 글에 이미 나온 문구를 계속 기다리던 문제를 고쳤습니다.
