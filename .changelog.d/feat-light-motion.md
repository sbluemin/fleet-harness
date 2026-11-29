---
branch: feat/light-motion
---

### fleet-console
#### Changed
- Merge Reduce motion and Calm avatars into a single Light motion setting that keeps working and attention-calling avatars moving smoothly while other looping motion rests to save GPU.
  ko: '움직임 줄이기'와 '아바타 차분하게'를 '가벼운 모션' 하나로 합쳤습니다. 작업 중이거나 사람을 부르는 아바타는 부드럽게 움직이고, 나머지 반복 모션은 쉬어서 GPU를 아낍니다.
- Lower Console's idle GPU and CPU use from animated avatars and looping effects without changing how they look.
  ko: 아바타와 반복 효과의 겉모습은 그대로 두고, Console이 가만히 있을 때 쓰는 GPU·CPU를 줄였습니다.
