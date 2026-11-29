---
branch: feat/computer-use-desktop-host
---

### fleet-desktop
#### Changed
- Computer Use now runs through the Fleet Desktop that manages a Console, so a WSL Console managed by Fleet Desktop on Windows can turn on Computer Use and control this Windows computer.
  ko: 컴퓨터 사용이 Console을 관리하는 Fleet Desktop을 통해 실행됩니다. 그래서 Windows의 Fleet Desktop이 관리하는 WSL Console에서도 컴퓨터 사용을 켜고 이 Windows 컴퓨터를 조작할 수 있습니다.

### fleet-console
#### Changed
- When the Fleet Desktop that manages this Console is closed or disconnected, Computer Use shows that it is not connected and resumes when Fleet Desktop reconnects.
  ko: 이 Console을 관리하는 Fleet Desktop이 꺼지거나 연결이 끊기면 컴퓨터 사용이 연결 안 됨으로 표시되고, Fleet Desktop이 다시 연결되면 이어서 쓸 수 있습니다.
