---
branch: feat/solo-commander
---

### fleet-console
#### Changed
- New objectives run with one Commander and no members. Split work that is independent or needs another model into separate objectives. Objectives created earlier keep their members.
  ko: 새 목표는 구성원 없이 지휘관 하나가 수행합니다. 독립된 일이나 다른 모델이 필요한 일은 목표를 나누세요. 이전에 만든 목표의 구성원은 그대로 유지됩니다.
#### Fixed
- Subagents of an Antigravity Commander can no longer change the objective board.
  ko: Antigravity 지휘관이 띄운 서브에이전트가 목표 보드를 바꾸지 못합니다.

### fleet-mobile
#### Changed
- Objectives without members no longer offer member controls.
  ko: 구성원이 없는 목표에서는 구성원을 추가하거나 지정하는 조작이 보이지 않습니다.
