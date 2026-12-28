---
branch: fix/chat-unpin-focus
---

### fleet-desktop
#### Changed
- The chat window no longer stays on top of other apps. Click another app and it comes to the front while the chat stays open behind it. If the chat is behind another app, the shortcut brings it forward instead of closing it.
  ko: 채팅창이 더는 다른 앱 위에 고정되지 않습니다. 다른 앱을 누르면 그 앱이 앞으로 오고 채팅은 닫히지 않은 채 뒤에 남습니다. 뒤에 있는 채팅은 단축키를 누르면 닫히지 않고 앞으로 나옵니다.
- Switch back to an open chat with Alt+Tab or Cmd+Tab and you can type right away to the Admiral or Commodore you were talking to.
  ko: Alt+Tab이나 Cmd+Tab으로 열려 있던 채팅에 돌아오면, 보고 있던 제독이나 사령관의 입력창에 바로 글을 쓸 수 있습니다.
#### Fixed
- On Windows, the shortcut brings back a minimized chat.
  ko: Windows에서 최소화한 채팅도 단축키를 누르면 다시 나타납니다.
- On Mac, closing the chat returns you to the app you used last, not the one you were in when you opened it.
  ko: Mac에서 채팅을 닫으면 채팅을 열 때 쓰던 앱이 아니라 마지막에 쓰던 앱으로 돌아갑니다.
