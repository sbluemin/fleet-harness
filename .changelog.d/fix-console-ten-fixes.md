---
branch: fix/console-ten-fixes
---

### fleet-console
#### Fixed
- Added a direct Sign in button when Admiral messages fail because your provider is not signed in.
  ko: 공급자에 로그인되지 않아 제독 메시지가 실패할 때 안내에서 바로 로그인할 수 있는 버튼을 추가했습니다.
- Kept Flow, Models, and Plugins in the URL and browser history so Back returns to your conversation and reloading preserves the open view, and remembered closed side panels across reloads.
  ko: 플로우, 모델, 플러그인 화면이 URL과 브라우저 뒤로 가기에 반영되어 새로고침해도 유지되며, 닫아 둔 목표 패널도 새로고침 후 닫힌 채로 남습니다.
- Cached and compressed Console assets, deferred What's New release notes until opened, moved quick-search conversation lookup to the server with fallback for older Cores, and batched startup Commodore requests.
  ko: 콘솔 자산 캐시·압축과 새 소식 지연 불러오기를 적용하고, 빠른 검색 대화 조회를 구버전 코어 폴백과 함께 서버 검색으로 옮겼으며, 시작 시 사령관별 반복 요청을 묶었습니다.
- Distinguished your-turn items from Commodore review items in Flow triage counts, wrapped Commodore map filter chips cleanly, sized triage status badges to their label, and polished search, shortcut, empty-chat, and remote-access copy.
  ko: 플로우 검토 대기함에서 내 차례와 사령관 확인 건수를 구분해 표시하고, 신경망 분류 단추 잘림과 검토 대기 배지 늘어남을 바로잡았으며, 검색 미리보기·단축키·빈 대화·원격 접속 문구를 다듬었습니다.
