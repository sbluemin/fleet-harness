# 제독 작전 무대 표제 글꼴 (Noto Serif KR Black 900)

- **원본**: Google Fonts `NotoSerifKR[wght].ttf` (`wght=900` 정적 인스턴스 추출)
- **라이선스**: SIL Open Font License 1.1 (`NotoSerifKR-OFL.txt`, Reserved Font Name 없음)
- **구성**:
  - `admiral-display-core.woff2` (~16 KiB): 고정 표제 문구(`작전 입안`, `작전 개시`, `전 함대, 출항`, `전권`, `입안 일지` 등) + 기본 ASCII + 문장부호
  - `admiral-display-ko-01.woff2` ~ `admiral-display-ko-16.woff2` (각 ~16–22 KiB, 합계 ~308 KiB): KS X 1001 상용 한글 2,350자 `unicode-range` 분할. 브라우저가 실제 화면에 쓰인 글자가 속한 조각만 내려받는다.
  - 전체 합계: 316.5 KiB (지연 로드되는 무대 청크 전용)
- **재생성**:
  ```bash
  uvx --with 'fonttools[woff]' python3 runtime/fleet-screen/features/admiral/client/stage/fonts/build-display-font.py
  ```
