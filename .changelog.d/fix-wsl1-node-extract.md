---
branch: fix/wsl1-node-extract
---

### fleet-desktop
#### Fixed
- A WSL Console now installs and starts in a WSL 1 distribution whose own `tar` cannot unpack files there, such as Ubuntu 26.04; it used to fail at "Installing".
  ko: 배포판의 `tar`가 파일을 풀지 못하는 WSL 1 배포판(예: Ubuntu 26.04)에서도 이제 WSL Console이 설치되고 시작됩니다. 전에는 설치 단계에서 실패했습니다.
