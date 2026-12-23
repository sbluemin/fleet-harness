---
branch: fix/companion-start-server-3e52
---

### fleet-desktop
#### Changed
- On Windows, Desktop Companion now follows the Console you start with. If you start with WSL, the Admiral, badges and chat on your desktop come from WSL.
  ko: Windows에서 데스크톱 컴패니언이 시작할 때 고른 Console을 따릅니다. WSL로 시작하면 바탕화면의 제독, 배지, 채팅이 모두 WSL의 것입니다.

#### Fixed
- Desktop Companion no longer turns itself back off when you start with WSL and Fleet Console on this computer is an older version.
  ko: WSL로 시작했을 때 이 컴퓨터의 Fleet Console이 옛 버전이어도 데스크톱 컴패니언이 다시 꺼지지 않습니다.
- If Desktop Companion cannot be turned on, Settings now tells you which Console to update or that the setting was not saved.
  ko: 데스크톱 컴패니언을 켜지 못하면 설정에서 어느 Console을 업데이트해야 하는지, 또는 저장하지 못했는지 알려 줍니다.
