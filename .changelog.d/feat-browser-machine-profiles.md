---
branch: feat/browser-machine-profiles
---

### fleet-desktop
#### Changed
- Fleet Browser on an SSH or WSL machine now keeps you signed in after its tabs close, whenever the main computer's browser is set to keep sign-ins. Each machine has its own sign-ins and history, so machines that shared the main computer's ask you to sign in once more, and removing a machine deletes what it kept.
  ko: SSH·WSL 머신의 플릿 브라우저도 본체 브라우저가 로그인을 남기도록 설정돼 있으면 탭을 닫은 뒤에도 로그인이 남아요. 로그인과 방문 기록은 머신마다 따로 저장돼서, 본체 로그인을 함께 쓰던 머신은 한 번 다시 로그인해야 해요. 머신을 빼면 그 머신에 저장된 것도 지워져요.
