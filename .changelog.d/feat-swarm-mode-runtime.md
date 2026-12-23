---
branch: feat/swarm-mode-runtime
---

### fleet-console
#### Added
- Add Swarm mode for Objectives so Commodores can run autonomous exploration and work through the shared folder without missions or evidence, then finish or promote a Swarm to a standard objective while preserving its shared folder, members, and conversation; downgrading to a pre-Swarm Console quarantines saved Swarm objectives as `.broken-*` files without automatic recovery.
  ko: 사령관이 임무·증거 없이 공유 폴더만으로 자율 진행하는 Swarm 목표를 만들고 결과를 마무리하거나 공유 폴더·구성원·대화를 이어 기존 목표로 승격할 수 있습니다. Swarm 도입 전 버전의 콘솔로 되돌리면 저장된 Swarm 목표가 `.broken-*` 파일로 격리되며 자동으로 복구되지 않습니다.
#### Fixed
- Keep stopped Objectives from waking their Commander on member failure or idle notices after a stop or Console restart while still preserving the member failure record until the Objective is resumed.
  ko: 중지한 목표가 중단 직후나 콘솔 재시작 뒤 구성원 실패·유휴 알림으로 지휘관을 다시 깨우지 않도록 막고, 구성원 실패 기록은 그대로 유지합니다.
