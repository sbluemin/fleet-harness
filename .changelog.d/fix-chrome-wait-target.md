---
branch: fix/chrome-wait-target
---

### fleet-console
#### Fixed
- Agents using Fleet Chrome no longer move on before a result appears because a wait without a target element was reported as successful.
  ko: 플릿 크롬을 쓰는 에이전트가 대상 요소를 지정하지 않은 대기를 성공으로 잘못 판단해, 결과가 나타나기 전에 다음 동작으로 넘어가던 문제를 고쳤습니다.
