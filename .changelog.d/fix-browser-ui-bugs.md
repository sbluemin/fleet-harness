---
branch: fix/browser-ui-bugs
---

### fleet-console
#### Fixed
- Browser screenshots and annotations can now be attached directly to Commodore conversations even when no Theater is linked, while archived read-only conversations remain blocked with a clear notice.
  ko: 작전 구역이 연결되지 않은 사령관 대화에도 브라우저 스크린샷과 주석을 바로 첨부할 수 있으며, 보관된 읽기 전용 대화에서는 안내 문구와 함께 계속 차단됩니다.

### fleet-desktop
#### Fixed
- Annotation comment pins now start at 1 independently of drawn strokes, wrap long text without clipping in attached images, and save in-progress annotations when switching tabs so you can resume on the original tab.
  ko: 주석 댓글 핀이 선·도형과 별도로 1번부터 매겨지고, 긴 글이 합성 이미지에서 잘리지 않으며, 탭을 바꾸면 작성 중 주석을 저장해 원래 탭에서 이어서 작업할 수 있습니다.
- Entering a new URL or opening a new tab while a slow page is loading now takes effect immediately, connection errors show a plain-language reason instead of a blank page, and overflowing vertical tab lists scroll automatically to the active tab.
  ko: 느린 페이지를 여는 중에도 새 URL 이동과 새 탭 열기가 바로 동작하고, 접속 실패 시 빈 화면 대신 원인을 안내하며, 세로 탭 목록이 넘칠 때 활성 탭이 보이도록 자동으로 스크롤됩니다.
