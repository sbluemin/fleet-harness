import type { Debugger } from "electron";

// 한 뷰 아래에서만 iframe 디버거 세션을 찾는다. 다른 탭·워커의 타깃을 열지 않는다.
// 렌더러마다 backendNodeId가 겹치므로 뷰의 음수 범위를 자식 세션에 할당한다.
// 세션 번호를 재사용하지 않아 떨어진 프레임의 ref가 다음 문서를 가리키지 않는다.
const NODE_RANGE = 2 ** 32;
const ATTACH = {
  autoAttach: true, flatten: true, waitForDebuggerOnStart: false,
  filter: [{ type: "iframe" }, { exclude: true }],
};
interface FrameSession { id: string; frame: string; serial: number }

export class BrowserFrameTargets {
  private readonly sessions = new Map<number, FrameSession>();
  private serial = 0;
  private attached?: Promise<unknown>;

  constructor(private readonly target: Debugger) {}

  event(method: string, params: { sessionId?: string; targetInfo?: { type?: string; targetId?: string } }): boolean {
    const { sessionId, targetInfo } = params;
    if (method === "Target.attachedToTarget" && targetInfo?.type === "iframe" && targetInfo.targetId && sessionId) {
      const serial = ++this.serial;
      this.sessions.set(serial, { id: sessionId, frame: targetInfo.targetId, serial });
      return true;
    }
    if (method === "Target.detachedFromTarget") {
      for (const [key, session] of this.sessions) {
        if (session.id === sessionId) this.sessions.delete(key);
      }
      // 뷰 자체의 종료는 DesktopEngine이 전달한다.
      return true;
    }
    return false;
  }

  private session(serial: number): FrameSession {
    const session = this.sessions.get(serial);
    if (!session) throw new Error("Could not find node: iframe detached");
    return session;
  }

  async send(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "Accessibility.getFullAXTree" && params.frameId) {
      if (!this.attached) {
        try { return await this.target.sendCommand(method, params); }
        catch { /* 주 세션에서 찾을 수 없는 프레임만 별도 타깃을 조회한다. */ }
      }
      this.attached ??= this.target.sendCommand("Target.setAutoAttach", ATTACH).catch(() => { this.attached = undefined; });
      await this.attached;
      const frame = [...this.sessions.values()].find((item) => item.frame === params.frameId);
      if (frame) {
        const tree = await this.target.sendCommand(method, {}, frame.id);
        for (const node of tree.nodes) {
          if (node.backendDOMNodeId !== undefined) node.backendDOMNodeId = -(frame.serial * NODE_RANGE + node.backendDOMNodeId);
        }
        return tree;
      }
    }
    const node = params.backendNodeId;
    if (typeof node === "number" && node < 0) {
      const frame = this.session(Math.floor(-node / NODE_RANGE));
      const result = await this.target.sendCommand(method, { ...params, backendNodeId: -node % NODE_RANGE }, frame.id);
      if (method === "DOM.resolveNode" && result.object?.objectId) {
        result.object.objectId = `frame:${frame.serial}:${result.object.objectId}`;
      }
      return result;
    }
    const object = typeof params.objectId === "string" && /^frame:(\d+):(.+)$/.exec(params.objectId);
    if (object) {
      const frame = this.session(Number(object[1]));
      const result = await this.target.sendCommand(method, { ...params, objectId: object[2] }, frame.id);
      if (method === "DOM.describeNode" && result.node?.backendNodeId) {
        result.node.backendNodeId = -(frame.serial * NODE_RANGE + result.node.backendNodeId);
      }
      if (method === "Runtime.callFunctionOn" && result.result?.objectId) {
        result.result.objectId = `frame:${frame.serial}:${result.result.objectId}`;
      }
      if (method === "Runtime.getProperties") {
        for (const prop of result.result) {
          if (prop.value?.objectId) prop.value.objectId = `frame:${frame.serial}:${prop.value.objectId}`;
        }
      }
      return result;
    }
    return this.target.sendCommand(method, params);
  }
}
