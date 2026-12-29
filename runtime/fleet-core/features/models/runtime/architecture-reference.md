# 모델 카탈로그와 직접 실행

모델 등록, 저장 좌표 이행, 런타임 선택 또는 위임 후보 산정을 변경할 때 해당 절을 읽는다. 이 패키지는 모델을 고르는 데 필요한 정보를 제공한다. 세션을 열고 CLI와 통신하는 책임은 실행 호스트와 각 런타임에 있다.

## 모델 등록과 좌표

[models.json](models.json)이 모델 목록의 유일한 원본이다. [src/models.ts](src/models.ts)는 이 파일을 검증하고 카탈로그를 만든다. 현재 세대만 등록한다. 모델 교체 시에는 이전 선택을 이어받을 수 있는 후속 모델만 명시한다. 같은 이름처럼 보인다는 이유로 다른 공급자의 모델을 후속 모델로 쓰지 않는다.

| 공급자 | 저장 좌표 예시 | 실행 시 해석 |
|---|---|---|
| Claude 구독 | `claude--opus-1m` | Claude Code의 `opus[1m]`. 설치된 CLI의 `supportedModels()`에서 버전과 강도를 읽는다. |
| Anthropic API 키 | `anthropic--opus-1m` | 같은 Claude 가족의 이름·점수·창·강도를 쓰되, 실행 호스트가 키 전용 홈을 고를 때까지 공급자 범위를 보존한다. |
| Codex | `codex--gpt-6.2-sol` | `runtimeNativeModel`이 `gpt-6.2-sol`과 강도를 반환한다. 앱 서버의 `model/list`는 선택한 모델·강도·속도의 지원 여부를 확인하는 데 쓰며 카탈로그를 대체하지 않는다. |
| Antigravity | `antigravity--gemini-4-neon` | `agy acp`의 `configOptions.model` 값과 `thought_level`을 쓴다. `availableModels`에 보이는 강도 접미사는 모델 ID가 아니다. |

`catalogModelRuntime`은 실행 엔진만 고른다. Claude 구독과 API 키는 엔진이 같으므로 인증 방식은 반드시 카탈로그의 공급자로 구분한다. 카탈로그 밖의 문자열이 실행 가능한 모델임을 이 함수로 판정하지 않는다. 사람이 명시한 모델이 없어지거나 해당 계정이 로그아웃되었을 때 다른 공급자나 계정으로 대신 실행하지 않는다.

Codex와 Antigravity는 강도 사다리가 있으면 시작 강도도 선언한다. 지정한 강도가 사다리에 없으면 그보다 높지 않은 단계를 고른다. Antigravity의 Orchestrator처럼 사다리가 없는 모델에는 강도를 보내지 않는다. `gemini-`로 시작하는 Antigravity 모델과 사용량 풀은 `agy`의 식별자이며 별도 API 키 공급자가 아니다.

## 컨텍스트 창과 속도

Codex의 카탈로그 창은 500,000토큰이다. 저장된 과거 ID의 `[1m]` 표식은 Codex의 창 크기가 아니다. [src/context.ts](src/context.ts)의 `compactThresholdTokens`는 실제 창에서 압축 시점을 계산한다. 시점은 창에서 16,000토큰을 뺀 값이며 사람이 바꾸는 설정은 없다. Claude Code가 `autoCompactWindow`에서 빼는 33,000토큰을 보정하는 계산은 Claude Code에만 해당한다. 런타임이 실제로 압축한 시점과 Fleet이 요청하는 시점은 구분한다.

속도는 모델 ID와 별개다. `withCatalogModelSpeed`는 모델이 지원하는 경우에만 Fast를 `priority`, Ultrafast를 `ultrafast`로 바꾼다. 명시한 `standard`는 저장된 상위 속도를 해제한다. Anthropic 키 경로에는 빠른 모드를 적용하지 않는다.

## 설정과 계정

[src/settings/](src/settings/)은 호스트가 전달한 Console 데이터 경로에서 모델 선택·강도·속도·공급자 우선순위를 읽는다. 기존 `ai-gateway.json` 파일명과 `claude-gateway--…[1m]` 입력은 이전 설치의 선택을 읽기 위한 호환 계약이다. 퇴역 공급자의 항목, 중계용 로그 설정과 압축 시점(`compactCeiling`)은 버리고 유효한 선택은 보존한다. `models` 부재는 아직 고르지 않은 상태이고 빈 목록은 모두 끈 상태이므로 같은 값으로 다루지 않는다. `fleet models [--json]`은 현재 슬롯의 설정을 읽기만 하며 계정 상태를 조회하거나 과거 파일을 옮기지 않는다.

구독 로그인·갱신은 CLI가 관리한다. [src/oauth/](src/oauth/)의 계정 관리와 [src/quota/](src/quota/)의 사용량 조회는 선택된 홈에 한정한다. 구독 토큰을 Fleet의 API 키 저장소에 복사하지 않는다. [src/auth/](src/auth/)가 관리하는 기존 `auth.json`과 공급자 ID는 저장 호환 계약이다. 공급자를 제거했다는 이유만으로 기존 자격 항목을 일괄 삭제하지 않는다.

## 위임 후보

[src/fleet/](src/fleet/)의 후보 산정은 배정 시점의 노출 설정과 쿼터 관측값을 사용하며 별도 조회를 시작하지 않는다. 모델 한도와 공유 풀 한도를 구분하고, 미관측·오래된 값은 소진이나 잔여량의 증거로 쓰지 않는다. 로그인되어 있고 켜 둔 모델 중 ‘먼저 쓰기’ 순서상 처음으로 사용 가능한 공급자의 모델만 남긴다. 이때는 사용 속도나 `critical` 여부와 관계없이 유효한 한도 중 하나라도 100% 사용한 모델만 제외한다. 리셋을 지나거나 오래된 관측은 소진으로 보지 않는다. 먼저 쓸 공급자가 없으면 일반 규칙대로 `critical` 모델을 제외한다. 측정 가능한 후보를 잔여 여유에 따라 먼저 두고, 측정 불가 후보 사이에는 임의의 여유 순위를 만들지 않는다.

Objective 지휘관·구성원 배정은 [routing-batch.ts](src/fleet/routing-batch.ts)에서 코드가 허용한 후보만 판단 모델에 제공한다. 지휘관 자동 배정은 켜 둔 강도 중 XHIGH 이하이고 [models.json](models.json)의 `roleThresholds.lead`에 도달한 모델·강도 조합으로 후보를 좁힌다. 해당 조합이 없으면 기존 후보를 사용한다. 구성원 배정은 이 필터를 적용하지 않고, 저장된 지휘관 모델과 강도를 `commanderAssignment`로 함께 보낸다.

판단 뒤 최신 설정과 한도로 후보를 다시 좁힌다. 판단이 실패하거나 선택한 모델이 빠졌으면 새 후보 중 첫 모델을 쓴다. 일반 후보가 모두 `critical`일 때 남은 여유가 가장 큰 모델을 택하는 예외는 이 배정 경로에만 있다. 먼저 쓰기가 켜져 있으면 이때도 소진이 확인된 모델은 쓰지 않는다.

Console은 지휘관과 구성원을 기동하기 전에 배정한다. 중첩 서브에이전트는 실행 중인 CLI가 관리하고, Workflow 단계별 배정은 폐지됐다. [routing-fallback.ts](src/fleet/routing-fallback.ts)의 코드 규칙은 이들 CLI 내부 호출을 가로채지 않는다.

판단 모델에 보내는 `model_pool`의 `scores`(지능 지수), `cost`(작업당 달러), `time`(작업당 분)은 노출한 `efforts`와 같은 순서다. 관측값이 없는 자리는 `null`로 두고, 노출한 강도에 관측값이 하나도 없는 지표는 생략한다.
