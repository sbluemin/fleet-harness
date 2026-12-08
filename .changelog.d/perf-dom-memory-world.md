---
branch: perf/dom-memory-world
---

### fleet-console
#### Fixed
- Switching quickly between Commodores no longer leaves stale status checks queued behind newer requests, and closed or deleted objectives, Commodores, and canceled image uploads no longer leave memory behind in long sessions.
  ko: 사령관을 빠르게 오갈 때 이전 상태 확인 요청이 뒤 요청을 막으며 쌓이지 않고, 닫거나 삭제한 목표·사령관과 취소한 이미지 업로드가 장시간 사용 중 메모리를 남기지 않습니다.

### fleet-desktop
#### Fixed
- Release remote preview streams, browser surfaces, and connection resources when tabs, connections, or windows close.
  ko: 탭·연결·창을 닫을 때 원격 미리보기 스트림, 브라우저 화면, 연결 자원이 남지 않도록 정리합니다.
