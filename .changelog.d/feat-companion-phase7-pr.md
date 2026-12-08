---
branch: feat/companion-phase7-pr
---

### fleet-desktop

#### Added
- Show pending consultation badges in Desktop Companion chat and process queued approvals continuously without reopening the dialog.
  ko: 데스크톱 컴패니언 채팅에서 대기 중인 상담 배지를 표시하고, 창을 다시 열지 않고도 결재함의 승인 요청을 연속으로 처리할 수 있습니다.
- Inspect tool call ledger records and restore archived objectives directly from Desktop Companion chat.
  ko: 데스크톱 컴패니언 채팅에서 원장 도구 실행 기록을 확인하고 보관된 목표를 바로 복원할 수 있습니다.

#### Changed
- Reduce crowding and stalling during autonomous roaming with large Desktop Companion groups while keeping characters spaced without overlap and improving small-group interaction on ultrawide displays.
  ko: 많은 데스크톱 컴패니언 캐릭터가 자율 산책할 때 정체를 줄이면서도 겹치지 않게 간격을 유지하고, 초광폭 화면의 소인원 교류를 개선했습니다.

#### Fixed
- Prevent routine cards and multi-item approval prompts from overlapping the composer in compact Desktop Companion chat windows, and restore reliable mouse clicks on the header avatar and pager controls.
  ko: 좁은 데스크톱 컴패니언 채팅 창에서 루틴 카드와 여러 건의 승인 안내가 입력창과 겹치지 않도록 고치고, 상단 아바타와 페이지 전환 버튼의 마우스 클릭이 정상 동작하게 했습니다.
- Unload any running The World 3D scene immediately when switching into Desktop Companion on window close, keep sidebar state in sync, eliminate listener leaks when opening and closing chat, detect fullscreen browser windows such as Microsoft Edge on Windows, and preserve Taskforce unread badges while hidden and across restarts.
  ko: 메인 창을 닫아 데스크톱 컴패니언으로 전환할 때 숨은 더 월드 3D 씬을 즉시 정리하고 사이드바 상태를 일치시켰으며, 채팅 창 여닫기 리스너 누수 제거, Windows Edge 등 전체화면 브라우저 자동 숨김 감지, 숨김 중 단체방 읽지 않은 배지 갱신 및 재시작 후 읽음 상태 유지를 고쳤습니다.

### fleet-console

#### Changed
- Play a celebratory cheer reaction in The World when a commodore delivers a completed objective report, using the shared command reaction policy.
  ko: 더 월드에서 사령관이 목표 완료 보고를 전달할 때 공용 지휘 리액션 정책에 맞춰 환호 리액션을 재생하도록 개선했습니다.
