# Console Agent SDK

Console feature(Objectives 등)는 `features/execution/shared/agent.ts`의 서버 계약과, Console 조합이 그 feature의 deps로 주입한 `AgentHost` 포트(`deps.agent`)를 사용한다. 실행 엔진·계정 홈·MCP 서버·자식의 작업 디렉터리를 직접 구성하지 않는다. 화면상의 Agent Objective이나 PTY를 만드는 API가 아니다.

```ts
import type { AgentEvent } from "../../execution/shared/agent.js";

const session = await deps.agent.createSession({
  model: "sonnet[1m]",
  effort: "low",
  systemPrompt: "Answer using only the supplied draft tools.",
  continuation: "oneshot",
  settlement: "result-required",
  timeoutMs: 600_000,
  tools: {
    builtins: [],
    custom: [{
      name: "draft",
      tools: [{
        name: "read",
        description: "Read this session's draft",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async (_args, { signal }) => {
          signal?.throwIfAborted();
          return { content: [{ type: "text", text: await draft.read() }] };
        },
      }],
    }],
  },
  onEvent(event: AgentEvent) {
    // 서버 내부 이벤트다. 제품별 브라우저 DTO는 따로 정제한다.
  },
});

await session.send("Review the draft.");
session.cancel();
await session.dispose();
```

## 계약

- `conversation`은 SDK 자식 세션을 이어간다. `oneshot`은 매 턴 독립 실행하며 이전 대화가 필요하면 제품이 프롬프트를 구성한다. provider 세션 ID는 노출하지 않는다. 이 포트로 연 세션은 모두 비영속이며, 새로 열면 새 대화다. 디스크에 남은 자식 이력으로 재개하는 API는 없다.
- `send`는 세션별 직렬 실행이다. `cancel`은 현재 턴만 중단하고 다음 턴은 허용한다. `dispose`는 영구 종료이며 신규 실행을 거절하고 자원 정리를 기다린다.
- `settlement: result`는 기존 실행 엔진의 결과 처리 의미를 유지한다. `result-required`는 결과 없는 종료를 `incomplete`로 보고하며 `timeoutMs`가 지정되면 watchdog을 사용한다.
- SDK가 내장 도구를 명시적으로 제한한다. 이 포트로 연 세션이 요청할 수 있는 내장 도구는 `WebSearch`, `WebFetch`, `SendMessage`, `ListAgents`, `Read`이며 생략하면 없다. `Read`는 요청한 세션에만 실리는 Agent SDK 내장 도구이며 경로를 제한하지 않는다. 셸·하위 Agent는 제공하지 않는다.
- `custom` 도구는 이 세션에만 연결된다. JSON Schema와 handler를 전달하며 provider SDK 핸들이나 MCP 인증 정보를 전달하지 않는다. handler는 취소 신호를 존중하고 쓰기 시 도메인의 stale-base·승인 방어를 유지해야 한다.
- `defineConsoleTool`(`features/execution/shared/actions.ts`)은 action형 도구의 광고 스키마와 Actions 서명을 만든다. 직접 주입하는 도구는 광고와 같은 필터로 parse해 action별 strict 검증을 수행한다. 사령관 세션의 기억·루틴·인텔·보드·사령관 관리는 `fleet-commodore` 커스텀 묶음 하나다. 보드는 `objective_view`·`objective_manage`·`objective_run`·`objective_review`·`objective_consult`, 사령관 관리는 `commodores`로 광고한다. 저장된 기록의 `objective`·`console_objectives`·`console_objectives_detail`·`console_commodores`는 화면과 집계가 계속 알아본다.
- Admiral MCP 등록부(`features/execution/host/admiral-mcp.ts`의 `register(name, tools, registration)`·`registerReserved(name, tools, { admit, refusal })`, feature deps의 `registerMcp`로 주입)는 feature가 상수로 소유한 전체 서버 이름으로 서버를 연다(예: Objectives의 `fleet-commander`·`fleet-member`). 이 이름이 세션의 도구 이름(`mcp__fleet-commander__*`)이 되므로 바꾸지 않는다. 역할 서버는 예약 등록으로 자기 역할 세션에만 토큰을 내고 화면 제스처가 없다. 호스트는 세션 라벨로 푼 호출자 목표를 `context.caller`로 넘기고, 풀리지 않으면 비워 둔다. 역할 서버는 그 호출자로만 목표를 고르고 `objectiveId` 입력을 받지 않는다. 사령관의 보드 도구는 목표를 여럿 다루므로 그 입력을 유지한다. 게이트가 없으므로 호출자에 따른 읽기·쓰기 권한은 도구가 `context.caller`로 스스로 가른다(Objectives: 읽기는 그 목표의 지휘관·구성원만, 쓰기는 지휘관만; `objective_search` 읽기는 구성원도 같은 사령관 범위로 한다). 지휘관·구성원 세션이 아닌 호출자는 `not_participant`로 거절된다. 도구가 닿는 곳이 사령관 하나의 범위뿐이면 `register(name, tools, { commodoreScoped: true })`로 등록한다. 그러면 호스트가 Objective 세션의 호출마다 세션 소속 사령관을 `context.commodoreId`로 싣고(풀리지 않으면 비움), 등록부의 `bindCommodore(commodoreId, directory)`가 그 서버들을 서버 이름 그대로 `tools.custom` 그룹으로 내준다 — 묶은 도구는 `context.commodoreId`가 그 사령관으로, cwd가 그 사령관 디렉터리로 고정되고 호출자는 없다. 사령관 세션은 이 길로 자기 범위의 도구만 받는다.
- `ConsoleControlHost`(`features/execution/shared/control-port.ts`, Objectives deps의 `consoleControl`)는 목표를 시작하거나 그 입력창에 메시지를 넣는다. 모든 Objective 세션은 채팅이며 자식 없이도 `live`이고 쉬는 상태는 `idle`이다. 터미널 표면 전환이나 휴면 세션용 `resume`·`sleep`은 제공하지 않는다. `prepareChat`은 소유한 채팅의 SDK 자식을 모델 턴 없이 미리 준비한다(목표 `muster`가 쓴다). 목표의 지휘관·구성원 사이 메시지는 역할 서버의 `message` 도구(member_message·message_commander)가 Console에 먼저 기록한 뒤 이 `send` 경로(도는 채팅 턴에 건넴)로 전달하며, 목표 세션은 `SendMessage`·`ListAgents`를 deny한 채 뜬다. `setCoordinates`는 자식이 없어도 검증한 모델·강도를 저장해 다음 기동에 적용한다. 호출자는 그 feature 자신이며 시트를 거치지 않는다. Objective·자식 세션의 `readObjectiveLaunch` 투영(세션 이름·모델·effort·개시)이 실제로 바뀌면(채팅 화면의 모델 적용·기동 좌표 갱신) `objective:launch-changed`가 `{ objectiveId, parentObjectiveId }` 힌트만 싣고 한 번 난다 — 구독자는 `objectiveRecords.get`으로 지금 값을 다시 읽는다.
- 실행 영수증과 자동 정책의 소유자는 Objective 또는 feature로 구분한다. feature 소유자는 feature 단위로 정책을 공유하므로 대화를 닫아도 유지되지만, 호스트 재시작 시에는 일시 중지되고 feature가 정리되면 더 실행하지 않는다.
- 임시 cwd·격리 SDK config·도구 연결은 Console 소유다. feature 조립 실패와 Console 종료 시에도 정리한다. 정상 종료를 거치지 않은 프로세스의 디스크 잔재는 세션 재개 권한이 아니다.
- `text`, `thinking`, `tool-start`, `tool-end`, `result`, `cancelled`, `compacted`, `compact-failed`, `input-started`, `input-cancelled`는 서버 이벤트다. 사용량은 공급자가 보고한 경우에만 포함한다. `usage.inputTokens`는 턴의 호출 합이고, 대화 크기는 마지막 호출의 입력인 `usage.contextTokens`다. 브라우저에 원시 도구 입력·오류·파일 경로를 그대로 전달하지 않는다. 모르는 이벤트 종류는 무시한다.
- `conversation` 세션은 문맥이 차면 같은 세션 안에서 대화를 요약해 이어 가고 그때 `compacted`(압축 전후 토큰)를 낸다. 요약에 실패하면 `compact-failed`를 내고 대화는 줄지 않는다 — 창을 넘긴 세션이면 이어지는 턴이 오류로 끝나므로, 오래 가는 세션의 소유자는 그때 세션을 바꾼다. `compactAt`(토큰)은 그 지점을 정한다. Claude와 Codex는 각 실행기의 압축 정책을 따른다. 모델의 전체 문맥 창과 실제 압축 지점은 구분한다. 생략하면 실행기의 기본 지점이다.
- 이 포트는 feature의 업무 권한이나 사용자의 최종 승인 규칙을 바꾸지 않는다.

## 사령관 보드 통합

사령관은 `features/commodore`, 보드는 `features/objectives`의 Console 기능이다. 둘은 `runtime/fleet-protocol/features/commodore/shared/contracts/`의 계약으로 연결하며, Console 조합이 직접 잇는다. Objectives는 사령관 세션·화면 구현을 가져오거나 직접 띄우지 않는다.

- 서버: Objectives feature가 반환한 `board` 어댑터(보드 도구·관측·목표 조회·언어)를 Console 조합(`runtime/fleet-core/core/host/bootstrap/server.ts`)이 `commodore.host.registerBoard(objectives.board)`로 등록하고, 반환된 해제 함수를 Objectives 정리 수명에 묶는다. 대기·운영 주체·정체·자기 쓰기 판정은 보드 어댑터가 소유한다. `commodore.host.commander(commodoreId)`(Objectives deps의 `commodoreCommander`)는 사령관이 만드는 목표의 지휘관 좌표를 읽기만 한다. 보드 어댑터가 없으면 사령관은 실행하지 않고 기존 데이터를 유지한다. 브라우저 view의 `boardReady`는 실행 가능 여부, `active`는 실험·저장된 자율 운영·보드 준비가 모두 충족된 상태다. 활성 글리프·상태 문장은 `active`를 사용하고, 저장된 스위치 위치는 보드가 없을 때 비활성화해 구분한다.
- 클라이언트: Console 조합(`runtime/fleet-screen/core/client/src/integration/feature-registry.ts`)이 `createCommodoreClient(objectivesCommodoreBoard)`로 보드 투영·구독·목표 열기·아바타 렌더러를 사령관에 넘기고, 사령관의 `CommodoreClientHost`(상태·구독·열기·언어·행 글리프)를 Objectives에 넘긴다. 공유 상태·기록·질문·기억 DTO는 `runtime/fleet-protocol/features/commodore/shared/contracts/`에 있다.
- 보드 검색: 사령관 `objectives`의 `search` action과 지휘관 `fleet-objectives`의 `search`는 `features/objectives/host/search.ts`의 `searchObjectives` 하나를 같은 입력(`searchInputShape`)으로 부른다. 원본은 `ObjectiveStore.records(commodoreId)`(보관 포함, 정리 제외)이고 범위는 도구가 정한다 — 사령관 묶음은 고정된 UUID, 지휘관은 자기 목표의 소유 사령관. 구성원은 받지 않는다.
- 사령관 HTTP는 `/api/v1/commodore/*`, SSE 채널은 `commodore`다. 요청은 `commodoreId`(UUID)를 사용한다. Theater에서 사령관을 찾는 라우트는 없다 — 사령관은 `commodore/list`로 고른다. `commodore/create { alias }`로 독립 사령관을 만들고, 폴더 선택의 one-use grant로 `commodore/theaters/add { commodoreId, folderGrantId, claudeTrustConsent? }`를 호출해 그 사령관의 Theater 목록에만 추가한다. Console 전역 등록은 만들지 않으며, 명시적 동의가 있으면 기존 Claude CLI의 폴더 신뢰 기록을 남긴다. SSE 사건은 `commodoreId`와 표시용 `theaterIds`를 싣는다. 보드 행위자는 `{ kind: "commodore", commodoreId }`이고 그 UUID는 목표를 소유한 사령관과 같아야 한다. 식별자가 없거나 옛 `theaterId`를 가진 행위자는 읽을 때 파일 소유자의 UUID로 복구하고, 소유자와 맞지 않는 기록은 원본을 보존한 채 그 목표만 보류한다. Theater는 사령관의 정체성이 아니며, 클라이언트·호스트 어디에서도 Theater에서 주인 사령관을 거꾸로 찾지 않는다 — 화면은 자기가 가리키는 사령관 UUID(`ConsoleState.getViewedCommodoreId`)를 쓴다. 클라이언트 제공자 id는 `commodore`지만 저장된 대화 표면 id `commodore`는 그대로 유지한다.

## 소비자

- Console 사령관 기능: 명시 생성한 UUID 엔티티를 `<Console 데이터 루트>/commodore/<UUID>/`에 저장한다. `state.json`의 `theaters: [{ path }]`는 그 사령관의 폴더 목록이며 같은 폴더를 여러 사령관이 추가할 수 있다. Console 전역 등록부와 그 목록·등록 API는 없다. 기동 이주는 버전 번호 대신 원본 모양으로 판정하며 원본 bytes를 보존하고 대상 소유 파일을 커밋·재확인한 뒤 등록부 키를 거둔다. 옛 식별자는 각 소유 폴더 행의 `legacyIds`에만 남긴다. 기존 소유 근거가 없는 옛 목표는 alias 없는 입양 사령관 아래로 옮기고, 목표 없는 고아 등록은 빈 사령관을 만들지 않는다. 판독 불명 행과 모호한 별칭은 `.archive-migration`의 명시 보류 기록으로 보존하며 런타임 목록이나 자동 재시도 입력으로 쓰지 않는다. 소유가 모호한 Wiki 원본도 기존 위치에서 보존한다.
- 목표는 `commodore/<UUID>/objectives/<id>/objective.json`에 살며 소유는 그 디렉터리의 UUID가 정한다. 최상위 `cwd`는 생성 때 고정되며 사령관의 폴더 목록 변경으로 다시 계산하지 않는다. 일반 도구 표면은 `{ commodoreId, theaterId }`로 그 사령관의 폴더를 열고, 명시적 목표 파일 링크만 `{ objectiveId }`로 고정 cwd를 해결한다(`WorkspacePaths.resolveObjectivePath`). 접근은 소유 사령관의 폴더·데이터 디렉터리 또는 해당 목표에 기록된 고정 cwd에 한하며 어휘·실경로 경계를 모두 검증한다. 폴더를 목록에서 빼도 기존 목표의 고정 cwd는 유효하지만, 사라졌거나 심볼릭 링크로 바뀐 경로는 다른 폴더로 대체하지 않고 `unavailable`로 답한다. 사령관이 만드는 목표의 cwd는 그 `objectives` 디렉터리이며, 사령관의 폴더 목록은 실행 때 추가 작업 디렉터리(`additionalDirectories`·`--add-dir`)로 붙는다. 이 경로들은 서버 내부이며 일반 브라우저 상태 투영에는 실리지 않는다.
- 사령관·지휘관·구성원 모두 Claude와 Codex는 구독 계정별 격리 홈을, agy는 단일 격리 홈을 쓴다. Anthropic API는 로그인하지 않은 별도 Claude 홈을 쓴다. 계정·공급자 전환이나 재시작 시 CLI 대화 ID로 재개하지 않는다. 사령관은 Fleet 원장과 보드 기반 요약을 새 세션 첫 턴에 받는다. Clear 뒤에는 요약이 없다. 턴 중 건넨 사람 메시지의 전달·취소도 상주 경로로 보고한다.
- 상주 세션은 `Bash`·`Glob`·`Grep`·`Read`·`Skill` 등 작업 도구를 받는다. Theater는 파일을 읽을 추가 폴더로 넘기되 그 스킬·MCP를 Fleet 플러그인으로 등록하지 않는다. Claude는 격리 홈의 설정 층(`user`)에서 서명 설정, 스킬, MCP, 훅을 직접 읽는다. 작업 폴더 상위의 프로젝트 설정은 열지 않으며 SDK 자동 메모리는 끈다. Fleet 관리 플러그인의 원본은 Console의 `commodore-plugins/`에 둔다.

## 플러그인 스킬과 MCP 연결

Console의 플러그인 목록에서 설치한 플러그인을 열고 **MCP 연결**에서 서비스별로 인증한다. 계정 로그인은 각 CLI가 관리한다. 같은 Console에서 같은 MCP 주소를 쓰는 세션은 Claude·Codex 계정을 바꿔도 연결을 공유한다. 연결 후 새 세션을 열면 적용된다.

- 일반 Streamable HTTP MCP는 Fleet이 OAuth 앱 등록과 토큰 갱신을 맡는다. GitHub와 Asana처럼 사전 등록이 필요한 서비스는 **앱 정보 입력**에서 표시한 콜백 주소를 해당 앱에 등록한 뒤 앱 정보를 입력한다. 동적 등록이 거부되면 서비스의 앱 등록 정책을 확인한다.
- Figma는 기존 Claude 로그인을 유지하며 Codex와 agy에는 주입하지 않는다. 기존 SSE·WebSocket 전송과 동적 헤더 명령도 Claude에서 직접 처리한다. 정적 키나 별도 명령으로 실행하는 MCP의 설정은 OAuth 연결과 구분한다.
- 연결을 해제하면 해당 주소의 기존 중계 권한도 회수한다. 저장소가 잠겨 있으면 운영체제 로그인 세션에서 잠금을 풀고 연결을 다시 확인한다. [열쇠 위치와 보호 범위](mcp-vault.md)를 참고한다.

각 CLI를 열 때 선택한 플러그인의 스킬과 MCP만 주입한다. 플러그인의 훅·명령어·에이전트는 주입하지 않는다. 목표에서 제외한 플러그인은 지휘관·구성원 세션에 전달하지 않는다. [공통 주입 목록](../runtime/fleet-protocol/features/execution/shared/session-injection.ts)은 스킬 이름과 MCP 출처, 실제 등록 이름을 담는다. 토큰·헤더·원본 URL·파일 경로는 담지 않는다.

### 기존 계정 홈 전환

Codex와 agy의 기존 홈은 처음 세션을 열 때 설치 기록, 경로와 내용이 일치하는 Fleet 설치분만 백업하고 등록을 비활성화한다. 세션을 열면 해당 설치분과 백업을 정리한다. 세션을 여는 데 실패하면 같은 홈을 준비 중인 다른 세션이 없는지 확인한 뒤 복원한다. 중단된 전환은 다음 실행에서 기록을 읽어 이어간다.

사용자 설치분, 수정본, 소유가 불분명한 항목과 로그인 정보는 보존한다. 겹치는 항목은 중복 주입을 피하기 위해 해당 플러그인을 건너뛰고 기록한다. 설정 파일을 안전하게 해석할 수 없어 이전이 보류되면 원본 설정과 이전 기록을 보존한 채 설정을 확인하고 세션을 다시 연다.
