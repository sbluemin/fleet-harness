---
branch: fix/native-role-homes
---

### fleet-console
#### Changed
- Claude and Antigravity sessions now use the skills, plugins, and MCP servers configured in their own CLI homes, alongside the plugins selected in Fleet. Antigravity chats saved only in the former isolated home stay there; opening one in Fleet starts a new conversation.
  ko: Claude와 Antigravity 세션은 Fleet에서 선택한 플러그인과 함께 각 CLI 홈에 설정한 스킬·플러그인·MCP 서버를 사용합니다. 예전 격리 홈에만 저장된 Antigravity 대화는 옮기지 않으므로 Fleet에서 다시 열면 새 대화로 시작합니다.
