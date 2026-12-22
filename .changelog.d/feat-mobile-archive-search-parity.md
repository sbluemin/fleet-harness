---
branch: feat/mobile-archive-search-parity
---

### fleet-mobile
#### Added
- Open unified search directly from the Home top bar on iOS and Android, search Admiral, Settings sections, available mobile commands, and server objective history while showing local results immediately, and match multi-word queries with highlighted text.
  ko: iOS와 Android 홈 상단 바에서 통합 검색을 바로 열고, 기기 결과를 먼저 보여 주면서 제독·설정·실행 가능한 모바일 명령·서버 목표 검색까지 여러 낱말과 강조 표시로 찾을 수 있습니다.
- Group archived items by Commodore with total counts, owner and expiry filters, two-line archive timestamps, read-only auto-cleanup notice, open-after-restore, and batch restore, while blocking archive mutations on read-only connections.
  ko: 보관함에서 총 건수·사령관별 묶음·사령관/기간 필터·2줄 보관 일시·자동 정리 읽기 전용 안내·복원 후 바로 열기·일괄 복원을 지원하고, 읽기 전용 연결에서는 복원과 보관을 차단합니다.
#### Changed
- Keep More hub Usage summaries live on both platforms, reset iOS search query and filter on reopen, show archived-tab loading and error states on iOS, and guard More navigation returns against background or unfocused taps.
  ko: 양 플랫폼 더보기 사용량 카드에 실시간 요약을 표시하고, iOS 검색 재진입 초기화와 보관됨 탭 로딩·오류 상태를 맞추며, 비활성·포커스 이탈 상태의 더보기 전환과 복귀 동작을 정비했습니다.
