---
branch: fix/console-dom-leaks
---

### fleet-console
#### Fixed
- Prevent gradual memory and CPU buildup during long Console sessions across The World, Neural Map, Objectives, and deleted Commodore or Taskforce drafts.
  ko: 더 월드, 신경망, 목표, 삭제된 사령관·태스크포스 초안을 오가며 장시간 콘솔을 사용할 때 메모리와 CPU 점유가 서서히 쌓이던 누수를 수정했습니다.

### fleet-desktop
#### Fixed
- Release background stream listeners, browser tab sessions, and detached browser window permissions cleanly when closing tabs, windows, or remote previews.
  ko: 브라우저 탭이나 분리 창, 원격 미리보기를 닫을 때 백그라운드 스트림 리스너와 탭 세션·창 권한 참조가 남지 않도록 정리했습니다.
