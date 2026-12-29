# Console의 MCP 로그인 정보 보관

[createMcpVault(root)](../runtime/fleet-core/features/commodore/host/mcp-vault.ts)는 Console이 지정한 `root/plugins/mcp-vault/`에 연결별 비밀값을 보관한다. 단독 Console과 Desktop에서 기동한 Console은 같은 운영체제 사용자와 같은 저장 경로를 쓰면 키를 공유한다. Desktop 설치나 별도 네이티브 헬퍼가 필요하지 않다.

| Console 실행 환경 | 열쇠 위치와 전제 |
| --- | --- |
| macOS | 로그인 키체인(`~/Library/Keychains/login.keychain-db`)의 `com.dotobokuri.fleet.mcp` 항목에 저장한다. 계정 이름과 디스크의 `key` 파일에는 무작위 열쇠의 SHA-256 지문만 둔다. 시스템의 [security](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.c)를 호출할 때 열쇠는 표준입력으로 보낸다. SSH나 로그인 세션 밖에서 실행하면 같은 사용자도 접근을 거부당할 수 있다. |
| Windows | 기본 Windows PowerShell로 [DPAPI의 CurrentUser 범위](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata.protect)를 사용한다. `key`에는 지문과 보호된 열쇠를 둔다. 키 자료는 표준입출력으로만 주고받는다. 해당 사용자 프로필과 PowerShell 실행 권한이 필요하다. |
| Linux와 WSL | `key`에 지문과 **감싸지 않은 열쇠**를 저장한다. 디렉터리 권한은 `0700`, 파일 권한은 `0600`이어야 한다. 두 파일을 함께 복사하면 복호화할 수 있어 보호 수준이 낮다. WSL에서는 Linux 권한을 유지하는 배포판 내부 경로를 쓴다. Windows의 DPAPI를 사용하지 않는다. |

## 보호 범위

- 저장소가 MCP 토큰을 디스크에 평문으로 기록하지 않도록 한다. 같은 사용자 권한의 프로그램, 관리자, 프로세스 메모리나 운영체제의 메모리 덤프에 대한 보호는 보장하지 않는다. 백업에도 같은 접근 제한이 필요하다.
- 최초 저장 시 256비트 열쇠를 만들고 연결 ID의 SHA-256 해시를 파일 이름으로 쓴다. [AES-256-GCM](https://nodejs.org/api/crypto.html#deciphersetauthtagbuffer-encoding)에 매번 새 96비트 IV와 연결 ID를 추가 인증 데이터로 제공한다. 파일을 다른 연결과 바꿔도 인증에 실패한다. 같은 연결의 과거 파일로 되돌리는 공격이나 파일 삭제를 막지는 않는다.
- 임시 파일을 같은 디렉터리에 배타적으로 만들고 완성된 암호문으로 원자적으로 교체한다. 최초 키 게시에는 하드 링크를 지원하는 파일 시스템이 필요하다. 연결을 삭제하면 해당 암호문만 지우며 공용 열쇠와 과거 백업은 남는다.

## 실패와 복구

`read`는 항목이 없을 때만 `null`을 반환한다. `mcp_vault_unavailable`은 키 잠김·유실, 권한 오류, 운영체제 도구 실패 등으로 저장소에 접근할 수 없음을 뜻한다. 이미 암호문이 있으면 열쇠를 새로 만들지 않는다. 운영체제의 키 보호가 실패해도 다른 보관 방식으로 전환하지 않는다. 원래 사용자 세션과 열쇠 접근을 복구한 뒤 다시 시도한다. 이때 기존 토큰이 유효하면 로그인할 필요가 없다.

`mcp_vault_corrupt`는 해당 암호문의 인증 실패를 뜻한다. 손상된 연결은 정상 백업을 복원하거나 재인증한다. 원래 열쇠를 완전히 잃으면 남은 암호문만으로는 복구할 수 없다. 명시적인 연결 삭제는 열쇠를 읽지 않고도 가능하다.
