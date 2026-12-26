---
branch: fix/mobile-admiral-ui
---

### fleet-console
#### Fixed
- Keep the mobile Admiral avatar inside its header chip when the keyboard opens, keep the composer layout intact when attaching or removing images, and let conversation messages and approval cards scroll continuously to the bottom edge.
  ko: 모바일 제독 채팅에서 키보드가 열릴 때 상단 칩 아바타가 넘치던 문제와 이미지를 첨부·삭제할 때 입력창 배치가 무너지던 문제를 고치고, 대화와 승인 카드가 잘리지 않고 하단까지 이어지도록 맞췄습니다.
#### Changed
- Compact the mobile Admiral composer by replacing the extra mode description line with mode-specific input placeholders while preserving screen-reader descriptions.
  ko: 모바일 제독 입력창의 모드별 설명 줄을 없애고 모드별 안내 문구로 통합해 입력창 높이를 줄였습니다.
