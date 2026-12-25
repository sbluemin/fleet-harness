---
branch: fix/admiral-large-image
---

### fleet-console
#### Fixed
- Photos larger than about 3 MB no longer fail when you send them to Admiral or a Commodore after Console has been running for a long time.
  ko: 콘솔을 오래 켜 둔 뒤 약 3MB가 넘는 사진을 제독이나 사령관에게 보내면 실패하던 문제를 고쳤습니다.
- When Admiral can't process a message, it marks that message, skips it and answers the ones after it instead of going silent.
  ko: 제독이 처리하지 못하는 메시지가 있으면 그 메시지에 표시를 남기고 건너뛴 뒤, 멈추지 않고 다음 메시지에 답합니다.
