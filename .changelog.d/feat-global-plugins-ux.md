---
branch: feat/global-plugins-ux
---

### fleet-console
#### Changed
- Apply installed plugins across all Commodores from one global list while keeping per-plugin commander and member toggles. Existing per-Commodore selections migrate automatically on startup without bypassing plugin trust or authentication checks.
  ko: 설치한 플러그인을 사령관별 지정 대신 모든 사령관에 공통 적용하고, 플러그인별 지휘관·구성원 적용 옵션은 그대로 유지했습니다. 기존 사령관별 설치 목록은 실행 신뢰 확인과 인증 경계를 유지한 채 기동 시 전역 목록으로 자동 이전됩니다.
- Streamline the Plugins screen by removing per-Commodore scope controls and separate marketplace management buttons in favor of a two-tab Plugins and Marketplaces flow with direct return to filtered browsing.
  ko: 플러그인 화면의 사령관 범위 선택과 별도 마켓플레이스 관리 버튼을 제거하고, 플러그인·마켓플레이스 2-탭 전환과 필터 복귀 동선으로 탐색 흐름을 단순화했습니다.
