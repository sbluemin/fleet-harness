---
branch: feat/antigravity-quota-auto-poll
---

### fleet-console
#### Changed
- Antigravity usage limits now refresh on their own every 15 minutes while Console is running, and the Refresh button still checks right away.
  ko: Console이 켜져 있는 동안 Antigravity 사용 한도가 15분마다 저절로 새로 고쳐지며, 새로고침 버튼으로 바로 확인할 수도 있습니다.
- Antigravity sessions and Antigravity usage now need agy 1.5.28 or later.
  ko: Antigravity 세션과 Antigravity 사용량 확인에 agy 1.5.28 이상이 필요합니다.
#### Fixed
- Antigravity usage no longer fails as a whole when agy leaves out one limit's remaining amount; that limit shows as unknown and the others still appear.
  ko: agy가 일부 한도의 남은 양을 알려 주지 않아도 Antigravity 사용량 전체가 실패하지 않습니다. 그 한도는 알 수 없음으로 표시되고 나머지 한도는 그대로 보입니다.
