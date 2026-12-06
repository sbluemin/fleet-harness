---
branch: feat/browser-v3-pr
---

### fleet-console
#### Added
- Move, resize, and maximize live Fleet Browser preview cards in Commodore chat, with non-overlapping placement for multiple previews and a dedicated button to open the tab in Fleet Browser.
  ko: 사령관 채팅의 실시간 플릿 브라우저 미리보기 카드를 드래그해 옮기거나 크기를 조절하고 최대화할 수 있으며, 여러 미리보기가 겹치지 않게 배치되고 전용 버튼으로 플릿 브라우저에서 탭을 열 수 있습니다.

#### Changed
- Fleet Browser agents can now read and interact inside same-origin iframes and open Shadow DOM, wait on partial URL or element text matches, distinguish duplicate controls by nearby context, and see immediate post-action side effects such as new tabs, failed requests, and new console errors.
  ko: 플릿 브라우저 에이전트가 동일 출처 iframe과 열린 Shadow DOM 내부 요소를 읽고 조작할 수 있으며, URL·텍스트 부분 일치 대기, 주변 문맥 기반 중복 요소 구분, 액션 직후 새 탭·요청 실패·콘솔 오류 요약을 지원합니다.

### fleet-desktop
#### Added
- Spot when another browser space needs your action from a banner beneath the address bar and jump straight to the requested tab, minimize an active handoff prompt into a slim bar, and stop individual agents operating in parallel from the spaces popover or tab menu.
  ko: 다른 브라우저 스페이스에서 조치가 필요할 때 주소창 아래 배너로 확인해 요청 탭으로 바로 이동할 수 있고, 활성 핸드오프 안내를 슬림 바로 최소화하거나 스페이스 팝오버·탭 메뉴에서 병렬 작업 중인 개별 에이전트만 중지할 수 있습니다.

#### Changed
- Narrow docked browser panes compress the background-activity chip before shrinking the URL field, and active tabs show color-coded agent badges so parallel work is easier to tell apart.
  ko: 좁은 도킹 브라우저 창에서도 URL 입력란을 지키도록 백그라운드 작업 칩이 먼저 축소되며, 작업 중인 탭에 에이전트별 색상 배지가 표시되어 병렬 작업을 구분하기 쉬워졌습니다.

#### Fixed
- Docked browser tabs wait for the address bar and tab strip to paint before presenting the page, preventing the first frame from covering browser controls.
  ko: 도킹된 브라우저 탭이 주소창과 탭 표시줄이 그려진 뒤에 페이지를 표시하도록 해 첫 프레임에서 브라우저 컨트롤이 가려지는 문제를 수정했습니다.
