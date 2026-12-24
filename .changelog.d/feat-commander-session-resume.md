---
branch: feat/commander-session-resume
---

### fleet-console
#### Changed
- Resume Commander and Member CLI conversations across idle eviction, post-completion reopen or extension, and Console restart when staying on the same provider and verified account, falling back to a fresh session on mismatch, expiry, or error and removing stored CLI session records when an objective is permanently deleted.
  ko: 같은 공급자와 확인된 계정에서 유휴 회수, 완료 뒤 다시 열기·확장, Console 재시작이 일어나면 지휘관과 구성원의 최신 CLI 대화를 이어 가고, 불일치·한도 초과·오류 시에는 새 세션으로 폴백하며, 목표를 영구 삭제할 때 격리 홈의 CLI 세션 기록도 함께 정리합니다.
