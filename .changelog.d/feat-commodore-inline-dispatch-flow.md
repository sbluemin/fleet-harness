---
branch: feat/commodore-inline-dispatch-flow
---

### fleet-console
#### Changed
- Commodore conversations now group objective board actions into interactive inline dispatch flows that collapse completed runs into single-line ribbons while keeping failures, retries, consultations, and questions readable without truncation on desktop and mobile.
  ko: 사령관 대화의 목표 보드 진행 기록이 인터랙티브 인라인 디스패치 플로우로 표시되어 완료된 흐름은 한 줄 리본으로 간결하게 접히고, 오류·재시도·자문·질문은 데스크톱과 모바일 모두에서 잘리지 않고 바로 읽힙니다.
#### Fixed
- Failed or unrelated Commodore board tool calls no longer display a nearby board action's decision reason.
  ko: 실패했거나 종류가 다른 사령관 보드 도구 호출에 인접한 보드 행위의 판단 근거가 잘못 표시되던 문제를 수정했습니다.
