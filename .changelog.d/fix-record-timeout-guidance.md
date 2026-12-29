---
branch: fix/record-timeout-guidance
---

### fleet-desktop
#### Fixed
- Save already-encoded frames as a truncated clip when a recording hits its timeout, start the timeout clock only after startup finishes, and report unsalvageable timeouts as `record_timeout` instead of `record_cancelled`.
  ko: 녹화가 제한 시간을 넘겨도 이미 인코딩된 프레임을 잘린 클립으로 저장하고, 시작 준비가 끝난 뒤부터 제한 시간을 재며, 저장할 프레임이 없는 시간 초과는 `record_cancelled` 대신 `record_timeout`으로 알립니다.

### fleet-console
#### Fixed
- Report recording timeouts separately from cancellations in `fleet-record`, and include the 60-second limit with guidance to split long waits in Fleet Browser command timeout errors.
  ko: `fleet-record`에서 녹화 시간 초과를 취소와 구분해 알리고, Fleet Browser 명령 시간 초과 오류에 60초 제한과 긴 대기를 나눠 실행하라는 안내를 함께 표시합니다.
