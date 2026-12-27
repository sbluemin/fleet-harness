---
branch: fix/cr251
---

### fleet-console
#### Changed
- Update Fleet Chrome to 0.1.13 to hide the live preview while you control a tab. Sharing resumes when you return control.
  ko: Fleet Chrome을 0.1.13으로 업데이트하면 탭에서 직접 작업하는 동안 미리보기가 가려지고, 조작을 돌려주면 화면 공유가 다시 시작됩니다.
- Switching Chrome tabs ends capture and preserves the recording so far. Call stop within two minutes to save the file.
  ko: Chrome에서 다른 탭으로 옮기면 그때까지의 녹화가 보존됩니다. 2분 안에 stop을 호출해 파일을 저장하세요.
- Fleet Chrome remembers each tab's screen size and theme during a turn and hides the cursor in screenshots by default.
  ko: Fleet Chrome이 한 차례 동안 탭별 화면 크기와 테마를 기억하고 기본 캡처에서 커서를 숨깁니다.
#### Fixed
- The small Chrome preview now shows the agent's latest action.
  ko: 작은 Chrome 미리보기에서 에이전트의 마지막 동작이 빠지던 문제를 고쳤습니다.
- Fleet Chrome blocks clicks on replaced rows and behind the control bar, respects locked fields, and keeps drafts open when Enter adds a line.
  ko: Fleet Chrome이 내용이 바뀐 행과 상태 막대 뒤의 클릭을 막고 잠긴 항목을 보호합니다. 여러 줄 입력칸에서 엔터로 줄을 바꿔도 초안이 제출되지 않습니다.
- Agents can scroll narrow Chrome pages without specifying coordinates and attach files by the field's name.
  ko: 에이전트가 좁은 Chrome 화면에서도 좌표 없이 스크롤하고 입력칸 이름으로 파일을 첨부할 수 있습니다.
