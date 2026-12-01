---
branch: refactor/remove-claude-session-hooks
---

### fleet-console
#### Removed
- Fleet no longer blocks or automatically assigns models to Claude Code subagents. Claude Code handles those calls, and Fleet still routes models for Objective Commanders and members.
  ko: Fleet은 Claude Code 하위 에이전트 호출을 차단하거나 모델을 자동 배정하지 않습니다. 이 호출은 Claude Code가 처리하며, Fleet은 목표의 지휘관과 구성원 모델을 계속 배정합니다.
