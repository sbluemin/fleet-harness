---
branch: fix/tab-protection-control
---

### fleet-console
#### Changed
- Fleet Browser now protects another agent's active tab from accidental edits, closures, and space-wide resizes, and scopes non-login handoffs to the requested tab so unrelated tabs keep running while manual control and login handoffs retain full-space protection.
  ko: 플릿 브라우저가 다른 에이전트의 작업 탭에 대한 오조작·닫기·스페이스 일괄 리사이즈를 기본 차단하고, 비로그인 인계는 요청 탭만 잠가 무관한 탭 작업을 유지하면서 수동 전체 제어와 로그인·공유 세션 보호는 유지합니다.
#### Fixed
- Prevent agents from overwriting values you edited after returning browser control by requiring fresh page observation, and stop in-flight waits immediately when you take manual control.
  ko: 브라우저 제어권을 돌려준 뒤 에이전트가 이전 참조로 사람의 입력값을 덮어쓰지 않도록 재관찰을 요구하고, 수동 제어를 가져오면 진행 중인 대기 호출이 즉시 종료되도록 수정했습니다.
