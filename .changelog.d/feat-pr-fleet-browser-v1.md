---
branch: feat/pr-fleet-browser-v1
---

### fleet-console
#### Added
- When a browser agent needs your help, open the requested tab from Approvals, extend your time, or return control to the agent.
  ko: 브라우저 에이전트가 도움을 요청하면 승인 패널에서 해당 탭을 열거나 시간을 연장하거나 제어권을 돌려줄 수 있습니다.

#### Changed
- Browser agents can read controls inside shadow DOM and distinguish between matching elements instead of acting on the wrong one.
  ko: 브라우저 에이전트가 섀도 DOM 안의 컨트롤을 읽고, 일치하는 요소가 여러 개일 때 대상을 구분할 수 있습니다.

### fleet-desktop
#### Changed
- See when an agent is working in another browser tab and jump to it from the address bar.
  ko: 에이전트가 다른 브라우저 탭에서 작업 중이면 주소창에서 확인하고 그 탭으로 이동할 수 있습니다.
- Mobile previews are centered and sized per tab, so previewing one page no longer resizes its neighbors.
  ko: 모바일 미리보기가 가운데에 표시되고 크기가 탭별로 적용되어 다른 탭의 크기는 그대로 유지됩니다.
