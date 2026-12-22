---
branch: feat/companion-admiral-only
---

### fleet-desktop
#### Changed
- Plan an operation with Admiral, reshape it and launch it inside the Desktop Companion chat, without switching to the Console window.
  ko: 데스크톱 컴패니언 채팅 안에서 제독과 작전을 입안하고 고쳐 출항까지 마칠 수 있습니다. 콘솔 창으로 넘어가지 않아도 됩니다.
- The chat window grows while you plan and returns to its size and place afterwards. It stays open when you click elsewhere or press Escape, and lets other apps come in front.
  ko: 입안하는 동안 채팅 창이 넓어졌다가 끝나면 원래 크기와 자리로 돌아옵니다. 바깥을 누르거나 Esc를 눌러도 닫히지 않고, 다른 앱을 누르면 그 뒤로 갑니다.
- Desktop Companion now shows only Admiral on your desktop. Commodores, desktop roundtables, and the actions that gathered or moved them are gone.
  ko: 데스크톱 컴패니언의 바탕화면에 제독만 남습니다. 사령관과 바탕화면 원탁, 사령관을 모으거나 비키게 하던 동작은 없어집니다.
- Commodores, Objectives, and TaskForces you open from the Companion chat now open in Fleet Console. Text you haven't sent is still there when you come back to the Companion.
  ko: 컴패니언 채팅에서 누른 사령관·목표·태스크포스는 Fleet Console에서 열립니다. 보내지 않은 글은 컴패니언으로 돌아왔을 때 그대로 남아 있습니다.
- Turning on Desktop Companion also turns on Admiral. If you already use Desktop Companion, Admiral turns on once after this update. If you turn Admiral off later, Desktop Companion turns off too.
  ko: 데스크톱 컴패니언을 켜면 제독도 함께 켜집니다. 이미 컴패니언을 쓰고 있었다면 업데이트 뒤 제독이 한 번 켜집니다. 그 뒤에 제독을 끄면 컴패니언도 함께 꺼집니다.
- Set Admiral's size on your desktop from the right-click menu or the tray. Automatic sizing stays the default.
  ko: 바탕화면 제독의 크기를 우클릭 메뉴나 트레이에서 고를 수 있습니다. 기본은 그대로 자동입니다.
- Admiral walks around the middle of the screen instead of across it. For new Companion users, Admiral also stays out of full-screen apps by default.
  ko: 제독이 화면 가운데를 가로지르지 않고 돌아서 걷습니다. 컴패니언을 새로 쓰는 사람은 전체 화면 앱에서 제독이 보이지 않는 것이 기본입니다.
- A small label above Admiral says when a report is ready, until you open the chat.
  ko: 보고가 끝나면 채팅을 열 때까지 제독 위에 작은 이름표가 보입니다.
- Badges above Admiral now show approvals, questions, and reviews waiting for you, including work you gave Commodores directly and work on other connected servers. Hover to see the two most urgent items.
  ko: 제독 위의 배지가 승인·질문·검토를 종류별로 알려 줍니다. 사령관에게 직접 시킨 일과 연결된 다른 서버의 일도 함께 셉니다. 마우스를 올리면 가장 급한 두 건이 보입니다.
- Select a badge or an item to open it in the Companion chat and approve, answer, or finish the review there.
  ko: 배지나 항목을 누르면 컴패니언 채팅에서 바로 열립니다. 그 자리에서 승인하고, 답하고, 검토를 마칠 수 있습니다.
- When more than one server is connected, switch between their Admirals inside the Companion chat. Each server keeps the text you haven't sent.
  ko: 연결된 서버가 둘 이상이면 컴패니언 채팅 안에서 다른 서버의 제독으로 바꿀 수 있습니다. 보내지 않은 글은 서버마다 그대로 남습니다.
#### Fixed
- On macOS, the Dock icon no longer disappears after you open the Companion chat.
  ko: macOS에서 컴패니언 채팅을 연 뒤 Dock 아이콘이 사라지지 않습니다.
- You can type right away when you open the Companion chat from Admiral or with the shortcut.
  ko: 제독을 누르거나 단축키로 컴패니언 채팅을 열면 바로 글을 쓸 수 있습니다.
- On macOS, Hide in full screen now hides Admiral on the display showing a full-screen app and leaves other displays alone.
  ko: macOS에서 '전체 화면에서 숨기기'가 전체 화면 앱이 있는 모니터의 제독을 숨깁니다. 다른 모니터에서는 그대로 보입니다.

### fleet-console
#### Fixed
- Text and images you haven't sent to Admiral stay with their server when you switch servers, and a message on its way is never left behind to be sent twice.
  ko: 다른 서버로 바꿔도 제독에게 보내지 않은 글과 그림이 그 서버에 남습니다. 보내는 도중에 바꿔도 이미 보낸 글이 남아 두 번 나가지 않습니다.
- Planning options no longer show a scrollbar when they all fit.
  ko: 작전 입안의 선택지가 다 보일 때 필요 없는 스크롤 막대가 나타나지 않습니다.
