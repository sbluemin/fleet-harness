---
branch: fix/companion-refresh-rate
---

### fleet-desktop
#### Fixed
- Fixed uneven Companion motion on displays that are not 60 Hz. Dragging the Admiral or a Commodore on a 75 Hz display drew only about 38 frames a second. It now draws 60 on any display that can show them. Smooth Motion always means 60 frames a second, even when they stand still or save battery.
  ko: 60Hz가 아닌 화면에서 컴패니언이 툭툭 끊겨 움직이던 문제를 고쳤습니다. 75Hz 화면에서 제독이나 사령관을 끌면 초당 38장쯤만 그렸는데, 이제 어느 화면에서든 60장으로 그립니다. 「부드럽게 움직이기」를 켜면 가만히 서 있거나 배터리를 아끼는 중에도 언제나 60장입니다.
