---
branch: feat/fleet-directories
---

### fleet-desktop
#### Changed
- SSH servers and WSL distributions now keep a separate folder for each computer that connects to them, so Consoles from different computers no longer get in each other's way. If commodores are already there, Fleet asks once whether to move them over with their conversations and settings or to start fresh. Servers you connected before this update get the same question, and nothing moves until you choose.
  ko: SSH 서버와 WSL이 연결한 컴퓨터마다 폴더를 따로 써서, 여러 컴퓨터의 콘솔이 서로 부딪히지 않습니다. 그곳에 쓰던 사령관이 있으면 대화와 설정까지 이전할지 새로 시작할지 한 번만 묻습니다. 업데이트 전에 연결해 둔 곳도 똑같이 물어보며, 고르기 전에는 아무것도 옮기지 않습니다.
