---
branch: perf/admiral-stage-first-open
---

### fleet-console
#### Fixed
- The window no longer freezes for seconds while the Admiral's operation planning stage opens for the first time on Windows.
  ko: Windows에서 제독의 작전 입안 무대가 처음 열릴 때 창이 몇 초씩 멈추지 않습니다.
- You can keep typing and attach files while a message to the Admiral is being sent. If sending fails, the message returns in front of what you typed since.
  ko: 제독에게 말을 보내는 동안에도 이어서 쓰고 파일을 붙일 수 있습니다. 보내지 못하면 그사이 쓴 글 앞에 원래 말이 돌아옵니다.

### fleet-desktop
#### Fixed
- When you first plan an operation from the Companion chat on Windows, the window no longer freezes for seconds or loses what you type while the stage opens. The existing stutter remains when the ship nameplates first appear (0.69 to 1.49 s in our virtual machine tests, 2.04 s at worst).
  ko: Windows의 컴패니언 채팅에서 작전 입안을 처음 시작할 때, 무대가 열리는 동안 창이 몇 초씩 멈추거나 친 글이 사라지지 않습니다. 배 명판이 처음 뜰 때의 끊김은 그대로 남아 있습니다(가상 머신에서 0.69~1.49초, 최대 2.04초).
