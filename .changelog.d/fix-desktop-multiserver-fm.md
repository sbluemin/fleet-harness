---
branch: fix/desktop-multiserver-fm
---

### fleet-desktop
#### Fixed
- Keep fonts, theme, language, and shortcuts owned by this device when switching to WSL or remote commodores, without asking remote servers for local system fonts.
  ko: WSL이나 원격 사령관으로 전환할 때 글꼴·테마·언어·단축키를 이 기기 설정으로 유지하고, 원격 서버에 로컬 시스템 글꼴을 묻지 않도록 고쳤습니다.
- Keep the local workspace and unified sidebar active when a WSL or remote connection stops, fails authentication, or is incompatible, with recovery and status controls inside the conversation stage and sidebar.
  ko: WSL이나 원격 연결이 끊기거나 인증 실패·미호환 상태가 되어도 로컬 화면과 통합 사이드바가 유지되며, 대화 영역과 사이드바에서 상태를 확인하고 복구할 수 있습니다.
