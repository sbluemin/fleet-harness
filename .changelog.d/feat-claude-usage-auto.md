---
branch: feat/claude-usage-auto
---

### fleet-console
#### Changed
- Claude usage now appears automatically for every signed-in account, including accounts where usage checks were turned off. The separate permission switch is gone.
  ko: 로그인한 모든 Claude 계정의 사용량이 자동으로 보입니다. 사용량 조회를 꺼 두었던 계정도 포함되며, 따로 허용하던 스위치는 없어졌습니다.
#### Fixed
- A Claude account that has been idle for a while no longer asks you to sign in again just because its usage could not be read.
  ko: 한동안 쓰지 않은 Claude 계정이 사용량을 읽지 못했다는 이유만으로 다시 로그인하라고 하지 않습니다.

### fleet-mobile
#### Changed
- Claude usage appears without a permission switch in the iOS and Android apps.
  ko: iOS와 Android 앱에서 허용 스위치 없이 Claude 사용량이 보입니다.
