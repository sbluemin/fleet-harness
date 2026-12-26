---
branch: feat/ssh-console-82c7
---

### fleet-desktop
#### Added
- Add a Console on a Linux server by its SSH address: Fleet installs it with your SSH key, connects through a tunnel, and leaves it running when you quit the app.
  ko: 리눅스 서버의 SSH 주소로 콘솔을 추가할 수 있어요. SSH 키로 접속해 설치하고 터널로 연결하며, 앱을 종료해도 서버의 콘솔은 계속 켜져 있어요.
#### Changed
- Adding a Console is now one window with one field for an SSH address or an access link. It also lists the servers in your SSH config and, on Windows, your WSL distributions.
  ko: 콘솔 추가가 입력칸 하나인 창으로 바뀌었어요. SSH 주소와 액세스 링크를 같은 칸에 넣고, SSH 설정에 있는 서버와 Windows의 WSL 배포판도 목록에서 고를 수 있어요.
