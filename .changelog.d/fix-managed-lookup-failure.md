---
branch: fix/managed-lookup-failure
---

### fleet-desktop
#### Fixed
- Fleet Browser tabs on a Console that Fleet Desktop manages, including a WSL Console, no longer close and reopen in the middle of an agent's work when Desktop briefly can't check that Console, for example when `wsl.exe` fails once. They still close as soon as the Console stops.
  ko: Fleet Desktop이 관리하는 Console(WSL Console 포함)의 Fleet Browser 탭이, 예를 들어 `wsl.exe`가 한 번 실패해 Desktop이 잠깐 그 Console을 확인하지 못할 때 에이전트 작업 도중 닫혔다 다시 열리지 않습니다. Console이 멈추면 지금처럼 바로 닫힙니다.
