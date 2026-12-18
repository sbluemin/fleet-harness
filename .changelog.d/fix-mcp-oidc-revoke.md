---
branch: fix/mcp-oidc-revoke
---

### fleet-console
#### Fixed
- Disconnecting an MCP server now requests token revocation even when the sign-in provider lists its revocation endpoint only in OpenID Connect settings.
  ko: 인증 서버가 OpenID Connect 설정에만 토큰 폐기 주소를 제공해도 MCP 연결을 해제하면 토큰 폐기를 요청합니다.
