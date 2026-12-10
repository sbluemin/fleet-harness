---
branch: fix/memory-consolidation-sweep
---

### fleet-console
#### Fixed
- Fix Commodore memory consolidation failing on Antigravity models and rejecting valid JSON responses, and record redacted failure details in consolidation logs.
  ko: Antigravity 모델에서 사령관 기억 정리가 실패하거나 정상 JSON 응답이 거절되던 문제를 수정하고, 실패 시 민감정보를 가린 진단 상세를 기록하도록 개선했습니다.

#### Changed
- Sweep all Commodore memories across every branch during consolidation without branch protection exclusions, deleting obsolete entries and merging duplicates directly without keeping archive snapshots.
  ko: 사령관 기억 정리 시 보호 갈래 예외 없이 전체 기억을 한 번에 훑어 낡은 기억을 보관 스냅샷 없이 바로 지우고 중복 기억을 합치도록 변경했습니다.
