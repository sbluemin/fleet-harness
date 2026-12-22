---
branch: fix/browser-tools-accuracy
---

### fleet-console
#### Fixed
- Browser automation tools now validate batched step arguments, report rejected form values and navigation or HTTP errors as failures, and reliably click wrapped links and label-wrapped checkboxes.
  ko: 브라우저 자동화 도구가 묶음 실행 단계의 인자를 검증하고 거부된 폼 입력·탐색 및 HTTP 오류를 실패로 알리며, 줄바꿈된 링크와 라벨로 감싼 체크박스도 정확히 클릭할 수 있습니다.
- Page reading, waiting, element search, tab comparison, and cross-origin iframe inspection now preserve full article and table content, detect post-action requests and SSE idle states, bound large console and batch outputs, and report cross-origin iframe origins and positions.
  ko: 페이지 텍스트 읽기·대기·요소 검색·탭 비교·교차 출처 iframe 안내에서 전체 글과 표 셀 구분을 보존하고, 직전 조작 이후 요청과 SSE 유휴를 감지하며, 긴 콘솔·배치 응답을 제한하고 교차 출처 iframe의 출처와 위치를 함께 안내합니다.
