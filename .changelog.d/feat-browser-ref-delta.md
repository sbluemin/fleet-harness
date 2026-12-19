---
branch: feat/browser-ref-delta
---

### fleet-console
#### Fixed
- Prevent Fleet Browser from clicking the wrong table or list row when page content shifts between observation and action.
  ko: 관찰과 클릭 사이에 표나 목록 행이 바뀌었을 때 Fleet Browser가 엉뚱한 행을 클릭하지 않도록 실행 전에 차단합니다.

#### Added
- Support incremental change observation in Fleet Browser so agents can detect updates on large pages without re-reading the entire page.
  ko: Fleet Browser에 이전 관찰 이후 변경분 조회를 추가해 큰 페이지 전체를 다시 읽지 않고도 바뀐 항목을 바로 파악할 수 있습니다.
