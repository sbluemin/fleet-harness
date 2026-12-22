---
branch: feat/mobile-decision-parity
---

### fleet-mobile

#### Changed
- Align iOS and Android decision responses with Console so pending items show consistent counts everywhere, surface waiting work first, and move through decisions one after another while keeping your place when you return.
  ko: iOS와 Android의 결정 응답 흐름을 콘솔에 맞춰 대기 중인 일을 어디서나 같은 숫자로 확인하고, 사람 확인이 필요한 항목부터 차례로 처리한 뒤 원래 화면이나 목록으로 자연스럽게 돌아올 수 있게 했습니다.

#### Fixed
- Show each computer-use approval request once on iOS and Android and open the approval panel directly instead of routing through objective details.
  ko: iOS와 Android에서 컴퓨터 사용 요청이 중복 표시되거나 목표 상세로 열려 승인할 수 없던 문제를 고쳐 한 줄로 표시되고 승인 패널로 바로 열리게 했습니다.
