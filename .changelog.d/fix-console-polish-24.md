---
branch: fix/console-polish-24
---

### fleet-console
#### Fixed
- Disable adding a Theater after a failed folder path lookup until you return to a valid folder, preventing the previous folder from being registered by mistake.
  ko: 없는 폴더 경로로 이동이 실패한 뒤에는 유효한 위치로 돌아갈 때까지 작전 구역 추가를 비활성화해 직전 폴더가 잘못 등록되지 않도록 고쳤습니다.
- Distinguish scheduled automatic retries from manual retries in the Commodore sidebar, and show readable text instead of raw table or OpenUI code in conversation search results.
  ko: 사령관 목록에서 자동 재시도 예약 상태를 수동 재시도 필요 상태와 구분해 표시하고, 대화 검색 결과에 표·OpenUI 작성 코드 대신 읽기 쉬운 텍스트가 나오도록 고쳤습니다.
- Keep focus while typing five-digit static Console ports, show validation feedback when the static port field is cleared, and hide Desktop-only settings from web settings search.
  ko: 5자리 고정 콘솔 포트를 입력할 때 초점이 풀리지 않게 하고 빈 입력 시 오류와 기존 저장값 유지를 안내하며, 웹 설정 검색에서 Desktop 전용 항목을 제외했습니다.
- Report actual connected provider counts in Models, separate unreachable MCP servers from sign-in errors, and distinguish marketplace fetch failures from empty catalog filters.
  ko: 모델 화면의 공급자 연결 수를 실제 연결 기준으로 표시하고, 닿지 못한 MCP 서버를 인증 실패로 안내하지 않으며, 마켓플레이스 받기 실패를 필터 결과 없음과 구분했습니다.
- Polish Console copy, accessibility labels, keyboard shortcut help, and narrow-viewport tab scrolling and search placeholders across Korean and English.
  ko: 한국어와 영어 전반의 콘솔 문구, 루틴 버튼 접근성 이름, 키보드 단축키 도움말, 좁은 화면 탭 스크롤 및 검색 안내 잘림을 다듬었습니다.
