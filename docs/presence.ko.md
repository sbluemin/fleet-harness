# 협업 표시층 연결하기

각 패널은 [공용 입구](../runtime/fleet-screen/core/client/src/runtime/server-presence.ts)에 현재 서버의 `ServerStore`와 패널의 `ownerDocument`를 넘긴다. 같은 창·서버에서는 같은 표시층을 받는다. 제품은 자기 등록만 해제한다. 커서 이름표는 기기 목록과 같은 언어로 공용 표시층이 붙인다. 별도 소켓, 표시층 생성, 전역 활동 초기화는 필요 없다.

**활동과 커서는 마지막으로 누르거나 입력한 패널 하나를 따른다.** 등록한 영역에서 `pointerdown`, `keydown`, `click`이 대상을 바꾼다. 단순 이동·포커스·스크롤·마운트는 바꾸지 않는다. 다른 패널 위로 이동만 하면 커서만 사라진다. 양쪽이 같은 대상을 활성화하고 서버가 허용한 뒤에만 이동과 클릭이 보인다. 승인 전 클릭은 재생하지 않는다.

## 대화 옆에 목표 상세를 열 때

아래 예시는 두 패널을 한 창에 연결한다. 실제로는 각 패널의 마운트 시점에 따로 등록해도 된다. 대화 행은 양쪽에 공통인 항목 ID를 쓴다.

```ts
const layer = getServerStorePresenceSurface(store, chatRoot.ownerDocument);
const chat = layer.registerTarget({
  surface: "flow", target: `conv:commander:${commodoreId}`, element: chatRoot,
});
const offRow = chat.registerAnchor({ anchor: `entry:${entryId}`, element: row });

const detail = layer.registerTarget({
  surface: "flow", target: `objective:${objectiveId}`, element: detailRoot,
});
detail.registerAnchor({ anchor: "section:brief", element: brief });

const onInput = () => chat.activate("editing");
editor.addEventListener("input", onInput);

// 각 패널을 닫거나 대상 ID가 바뀔 때 해당 패널의 정리 함수만 호출한다.
function closeDetail() { detail.dispose(); }
function closeChat() {
  editor.removeEventListener("input", onInput);
  chat.dispose();
}
```

- 행만 사라질 때는 `offRow()`를 호출한다. 패널의 `dispose()`는 남은 앵커도 정리한다. 활성 패널을 닫으면 같은 창에서 최근 사용한 남은 패널로 돌아가고, 없으면 활동을 끝낸다.
- 실제 입력마다 `activate("editing")`을 호출한다. 5초간 입력이 없으면 보기로 돌아간다. 창이 포커스를 잃으면 작성·끌기·조작 상태를 해제한다. 작성 완료 등 뒤늦게 오는 갱신은 `setMode("viewing")`을 쓴다. 비활성 패널은 활동을 가져오지 않는다.
- 본창과 독립 창은 각자의 문서에 등록한다. 새 창에서 실제 상호작용으로 활성화하고 이전 패널의 `dispose()`만 호출한다. 공용 클라이언트에 직접 `setActivity`나 `setSender`를 호출하지 않는다.
- [대상·앵커 형식](../runtime/fleet-protocol/foundation/presence/contract.ts)은 `formatPresenceTarget`과 `formatPresenceAnchor`로 만들 수 있다. 잘못된 ID로 `null`이 오면 등록을 건너뛴다. 그룹 대화는 `conv:group:<id>`, 보드는 `board:<id>`와 `card:<id>`, 브라우저는 `tab:<id>:<pageEpoch>`와 `viewport`, 월드는 `world:<id>`와 `signpost:<id>`를 쓴다. 검토 대기와 우체통은 활동만 지원한다.
- 메뉴는 받은 대상 ID를 현재 서버의 화면 데이터와 대조해 목표명이나 대화 상대를 찾고, 이름을 모르면 종류만 표시한다. 서버가 확인할 수 있는 대상과 실제 보이는 요소만 연결한다. 입력값·키·URL·제목을 보내지 않는다. 민감한 영역은 `data-presence-exclude="true"` 또는 앵커의 `canShowAt`으로 제외한다. 모바일은 목록만 사용한다.

## 컴패니언처럼 별도 활성 스트림을 쓸 때

`createPresenceClient`는 `@fleet-console/screen/connection`에서 가져온다. 활성 스트림 소유자가 서버별로 클라이언트를 한 번 만들고 첫 기기 목록이 오기 전에 붙인다. `getClientPresenceSurfaces`는 위 공용 입구와 같은 모듈에서 가져온다. 비활성 서버의 백그라운드 스트림에는 붙이지 않는다.

```ts
const client = createPresenceClient({ ownsStream: false });
let detach = client.attach(activeStream);
const surfaces = getClientPresenceSurfaces(client);
const layer = surfaces.get(document);
const chat = layer.registerTarget({
  surface: "companion", target: `conv:commander:${commodoreId}`, element: chatRoot,
});
// 앵커 등록과 입력 처리는 위와 같다. 대화를 닫을 때 chat.dispose()를 호출한다.
function shutdown() {
  surfaces.dispose();
  detach();
  client.dispose();
}
```

스트림만 교체할 때는 이전 `detach()`를 호출하고 `detach = client.attach(nextStream)`으로 해제 함수를 바꾼다. 스트림 자체는 원래 소유자가 닫는다. 같은 로컬 셸에서 두 창 모두 기존 이벤트 티켓의 `1/desktop` 협상을 사용하면 한 기기로 묶인다. 실제 입력을 받은 창이 대표로 발신한다.
