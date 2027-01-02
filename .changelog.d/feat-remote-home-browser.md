---
branch: feat/remote-home-browser
---

### fleet-desktop
#### Added
- Choose in Manage machines whether AI on each SSH or WSL machine may use this computer's Fleet Browser and Chrome. AI there now knows that it browses from another computer.
  ko: SSH나 WSL 머신의 AI가 이 컴퓨터의 플릿 브라우저와 크롬을 쓸지 머신 관리에서 머신마다 정할 수 있습니다. 그 AI는 이제 다른 컴퓨터에서 브라우징한다는 것을 압니다.
- Turn on the tunnel for an SSH machine to open its development servers at this computer's localhost.
  ko: SSH 머신의 터널을 켜면 그 머신의 개발 서버를 이 컴퓨터의 localhost로 열 수 있습니다.

#### Changed
- SSH and WSL machines can no longer use this computer's Fleet Browser or Chrome until you turn them on in Manage machines, including machines you already added.
  ko: 이미 추가한 머신을 포함해 SSH와 WSL 머신은 머신 관리에서 켜기 전까지 이 컴퓨터의 플릿 브라우저와 크롬을 쓸 수 없습니다.
- All machines now share this computer's Fleet Browser sign-ins and history. Sign-ins saved separately for a machine are no longer used.
  ko: 이제 모든 머신이 이 컴퓨터의 플릿 브라우저 로그인과 방문 기록을 함께 씁니다. 머신마다 따로 저장했던 로그인은 더 이상 쓰지 않습니다.
