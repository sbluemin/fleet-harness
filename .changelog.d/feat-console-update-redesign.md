---
branch: feat/console-update-redesign
---

### fleet-console
#### Changed
- Check the version and update a local or remote Console from its management panel. Restart confirmation, progress and failures identify the affected Console.
  ko: 로컬과 원격 Console 모두 관리 화면에서 버전을 확인하고 업데이트할 수 있습니다. 재시작 확인과 진행 상황, 실패 안내에 대상 Console이 표시됩니다.

### fleet-desktop
#### Fixed
- Update a Desktop-managed Console, including WSL, without restarting the app or other Consoles. Older managed WSL installations may need one local update on the managing Windows Desktop first.
  ko: 앱이나 다른 Console을 재시작하지 않고 WSL을 포함한 Desktop 관리 Console을 업데이트할 수 있습니다. 구버전 관리형 WSL은 먼저 관리 Windows Desktop에서 한 번 업데이트해야 할 수 있습니다.
