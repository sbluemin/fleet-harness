---
branch: fix/flow-malfunctions-3
---

### fleet-console
#### Fixed
- Keep existing draft text and references when using quick-instruction preset buttons on Flow cards, prepending the preset prompt instead of replacing the input.
  ko: 플로우 카드의 빠른 지시에서 문구 단추를 눌러도 적어 둔 글과 참조를 지우지 않고 문구를 앞에 붙입니다.
- Close Flow search first when pressing Escape in the search box so an open quick-add objective draft is not discarded.
  ko: 플로우 검색칸에서 Esc를 누르면 열려 있는 목표 추가 초안을 지우지 않고 검색부터 닫습니다.
- Restore the open Decision Packet item and progress when returning to Flow after answering a question in Commodore chat.
  ko: 결정 패킷의 질문에서 사령관 대화로 갔다가 플로우로 돌아오면 보던 패킷 자리와 처리 건수가 그대로 이어집니다.
