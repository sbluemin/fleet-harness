---
branch: feat/browser-v4-pr
---

### fleet-console
#### Added
- Fleet Browser agents can now upload files from the active Theater and Objective shared folders, hover elements by reference, submit filled inputs in one step, wait on network requests or network idle, filter network logs to errors only, and answer page prompt dialogs.
  ko: 플릿 브라우저 에이전트가 현재 시어터와 목표의 공유 폴더 파일을 업로드하고, 요소 참조로 호버하거나 입력 후 제출을 한 번에 수행하며, 네트워크 응답·유휴 대기, 오류 요청 필터링, 페이지 prompt 대화상자 응답을 지원합니다.
- Live Fleet Browser preview cards in Commodore chat now display handoff countdowns, expiration status, and reasons, with a direct button on the status badge to open the waiting tab.
  ko: 사령관 채팅의 실시간 플릿 브라우저 미리보기 카드에 핸드오프 남은 시간·만료 상태·사유가 표시되며, 상태 배지를 눌러 대기 중인 탭으로 바로 이동할 수 있습니다.

#### Fixed
- Agent pointer clicks now align accurately when Fleet Browser scales down an emulated viewport to fit a narrow pane, and maximizing a live browser preview card dismisses open header popovers.
  ko: 좁은 창에 맞춰 축소된 에뮬레이션 뷰포트에서도 에이전트 포인터 클릭 위치가 정확히 맞도록 수정했으며, 실시간 브라우저 미리보기 카드를 최대화할 때 열려 있던 헤더 팝오버가 자동으로 닫힙니다.

### fleet-desktop
#### Added
- Page prompt dialogs in Fleet Browser now appear inside the browser chrome with a text field, and the cross-space handoff banner shows the handoff reason, expiration status, and a count badge to inspect all waiting spaces.
  ko: 플릿 브라우저의 페이지 prompt 대화상자가 입력란을 포함한 브라우저 크롬 카드로 표시되며, 다른 스페이스 핸드오프 배너에 사유·만료 상태와 대기 중인 전체 스페이스를 열어 보는 건수 배지가 추가되었습니다.

#### Changed
- Narrow docked browser panes automatically collapse a pinned vertical tab rail without changing your saved preference, keep the address bar usable alongside viewport chips, and scale oversized emulated viewports proportionally with the agent cursor aligned.
  ko: 좁은 도킹 브라우저 창에서는 저장된 설정을 바꾸지 않고 고정된 세로 탭 레일을 자동으로 접고 뷰포트 칩과 함께 있을 때도 주소창 공간을 유지하며, 창보다 큰 에뮬레이션 뷰포트를 비율대로 축소 표시하면서 에이전트 커서 위치를 정렬합니다.
