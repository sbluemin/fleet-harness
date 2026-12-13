import type { CdpClient } from "./cdp.js";
import { HANDOFF_FIELD_FUNCTION } from "./handoff-field.js";

export type TargetChange = "changed" | "unchanged" | "unknown";
export interface HandoffTarget {
  label: string | null;
  compare(): Promise<TargetChange>;
  release(): void;
}

// 선택값은 페이지의 격리된 실행 문맥 안에서만 비교한다. 호스트로 꺼내는 것은 안전한 라벨과 판정뿐이다.
export async function prepareHandoffTarget(client: CdpClient, sessionId: string, frameId: string | null, backendNodeId: number, current: () => boolean): Promise<HandoffTarget | null> {
  const objectGroup = `handoff-${crypto.randomUUID()}`;
  const release = () => { void client.send("Runtime.releaseObjectGroup", { objectGroup }, sessionId).catch(() => {}); };
  try {
    let targetFrameId = frameId;
    if (!targetFrameId) {
      const tree = await client.send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree", {}, sessionId);
      targetFrameId = typeof tree?.frameTree?.frame?.id === "string" ? tree.frameTree.frame.id : null;
    }
    if (!targetFrameId || !current()) return null;
    const { executionContextId } = await client.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: targetFrameId, worldName: "fleet-handoff" }, sessionId);
    if (!executionContextId || !current()) return null;
    const { object } = await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId, executionContextId, objectGroup }, sessionId);
    if (object.objectId && current()) {
      const { result } = await client.send<{ result: { objectId?: string } }>("Runtime.callFunctionOn", {
        objectId: object.objectId, objectGroup,
        functionDeclaration: `function(){
          const read = (${HANDOFF_FIELD_FUNCTION}).bind(this);
          const before = read(true);
          if (!before) return null;
          return { label: before.label, compare(){
            const after = read(false);
            if (!after || before.kind !== after.kind) return 'unknown';
            if (before.state !== after.state) return 'changed';
            if (before.popup !== null && after.popup !== null && before.popup !== after.popup) return 'changed';
            return 'unchanged';
          }};
        }`,
      }, sessionId);
      if (result.objectId && current()) {
        const read = async (functionDeclaration: string) => {
          const response = await client.send<{ result: { value?: unknown }; exceptionDetails?: unknown }>("Runtime.callFunctionOn", {
            objectId: result.objectId, functionDeclaration, returnByValue: true,
          }, sessionId);
          return response.exceptionDetails ? undefined : response.result.value;
        };
        const label = await read("function(){ return this.label; }");
        if ((label === null || typeof label === "string") && current()) return {
          label: typeof label === "string" && label ? label : null,
          release,
          async compare() {
            try {
              const change = await read("function(){ return this.compare(); }");
              return change === "changed" || change === "unchanged" ? change : "unknown";
            } catch { return "unknown"; }
            finally { release(); }
          },
        };
      }
    }
  } catch { /* 참조가 사라져도 원래 부탁은 전달한다. */ }
  release();
  return null;
}
