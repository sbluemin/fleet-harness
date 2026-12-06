---
branch: fix/agent-reclaim-be71
---

### fleet-console
#### Fixed
- Release memory held by completed objectives and idle agent sessions without interrupting ongoing work or losing objective conversations.
  ko: 진행 중인 작업이나 목표 대화 기록을 잃지 않고, 완료한 목표와 유휴 에이전트 세션이 차지하던 메모리를 회수합니다.
