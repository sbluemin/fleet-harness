---
branch: fix/browser-2296
---

### fleet-console
#### Added
- Fleet Browser reports browser-side form errors when an agent fills a field, including a format hint when available.
  ko: Fleet Browser에서 에이전트가 양식을 입력하면 브라우저가 감지한 오류와 페이지가 제공하는 형식 안내를 바로 확인할 수 있습니다.
#### Fixed
- Fleet Browser blocks clicks using a screenshot's geometry version after the top-level page scrolls.
  ko: Fleet Browser에서 페이지 본문을 스크롤한 뒤 이전 캡처의 화면 정보를 사용하면 잘못된 위치를 클릭하기 전에 멈춥니다.
