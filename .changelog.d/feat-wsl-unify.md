---
branch: feat/wsl-unify
---

### fleet-desktop
#### Added
- Add a WSL Console from the same window as SSH servers on Windows. Fleet installs, starts and connects it in one step, and the distribution no longer needs build tools.
  ko: Windows에서 SSH 서버와 같은 창에서 WSL 콘솔을 추가할 수 있습니다. 설치부터 시작·연결까지 한 번에 진행되고, 배포판에 빌드 도구가 없어도 됩니다.
#### Changed
- On Windows, Fleet opens on the Console you used last instead of asking where to start. WSL Consoles that were on when you quit start again, and ones you stopped stay off.
  ko: Windows에서 시작할 콘솔을 묻지 않고 마지막에 쓰던 콘솔로 열립니다. 종료할 때 켜져 있던 WSL 콘솔은 다시 켜지고, 직접 중지한 콘솔은 꺼진 채로 둡니다.
