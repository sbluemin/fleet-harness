---
branch: refactor/retire-pty-e05-integration
---

### fleet-console
#### Removed
- Removed built-in terminal sessions, the standalone Claude Code CLI launcher, terminal settings, and legacy compatibility relay APIs; chat sessions with Claude Agent SDK and AGY CLI continue to work as before, and chat reading width and history auto-fold remain available in Settings.
  ko: 내장 터미널 세션, 독립 Claude Code CLI 런처, 터미널 설정, 구버전 호환 릴레이 API를 제거했습니다. Claude Agent SDK와 AGY CLI 기반 채팅은 그대로 동작하며, 채팅 읽기 폭과 이전 대화 자동 접기는 설정에서 계속 사용할 수 있습니다.

### fleet-desktop
#### Removed
- Removed built-in terminal WebSocket relaying and native PTY installation checks so Desktop relays chat sockets only.
  ko: 내장 터미널 WebSocket 중계와 네이티브 PTY 설치 검사를 제거해 데스크톱이 채팅 소켓만 중계하도록 정리했습니다.
