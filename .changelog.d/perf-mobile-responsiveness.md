---
branch: perf/mobile-responsiveness
---

### fleet-console
#### Changed
- Improved mobile typing, tap feedback, drawer, bottom sheet, and conversation switching responsiveness while keeping the existing design and motion.
  ko: 기존 디자인과 모션을 유지하면서 모바일 타이핑, 버튼 탭 반응, 드로어·바텀시트 및 대화방 전환 반응성을 개선했습니다.

#### Fixed
- Fixed sent message bubbles appearing at mismatched positions on mobile across Commodore, Commander, and Taskforce conversations during keyboard open/close, multiline, and consecutive sends.
  ko: 모바일 사령관·지휘관·태스크포스 대화에서 키보드 열림/닫힘, 다중행, 연속 전송 시 말풍선이 어긋난 위치에서 나타나던 문제를 수정했습니다.

### fleet-mobile
#### Changed
- Reduced redundant WebView resize, native bridge, and layout overhead during keyboard transitions and sheet switches on Android.
  ko: Android에서 키보드 전환과 시트 이동 중 불필요한 WebView 리사이즈, 네이티브 브리지 및 레이아웃 부담을 줄였습니다.
