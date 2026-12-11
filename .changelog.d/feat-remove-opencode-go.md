---
branch: feat/remove-opencode-go
---

### fleet-console
#### Removed
- OpenCode Go is no longer offered as a Model Gateway provider; its models, API key sign-in, and usage quota card have been removed without migrating or deleting existing files on disk.
  ko: OpenCode Go가 더 이상 모델 게이트웨이 공급자로 제공되지 않습니다. 해당 모델, API 키 로그인, 사용 한도 카드가 제거되며, 기존 디스크 데이터는 자동으로 변환하거나 삭제하지 않습니다.

### fleet-cli
#### Removed
- OpenCode Go sign-in and status entries have been removed from `fleet gateway`; provider API key sign-in now offers Gemini and Anthropic.
  ko: `fleet gateway`에서 OpenCode Go 로그인과 상태 항목을 제거했습니다. 공급자 API 키 로그인은 이제 Gemini와 Anthropic을 제공합니다.
