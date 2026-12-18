---
branch: fix/commodore-create-routing
---

### fleet-console
#### Changed
- Commodores can create other Commodores during routines or after receiving a message from another Commodore, even without a new message from you.
  ko: 이제 새로 메시지를 보내지 않아도 사령관이 루틴을 실행하거나 다른 사령관의 메시지를 받았을 때 새 사령관을 만들 수 있습니다.
#### Fixed
- You can leave the Commander model unspecified when creating a Commodore even if Opus is off for automatic routing.
  ko: 자동 라우팅에서 Opus를 꺼 두어도 지휘관 모델을 생략하고 사령관을 만들 수 있습니다.
