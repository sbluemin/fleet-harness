import type { RuntimeEvent } from "@fleet-console/agent-runtime/canonical";
import type { SubagentCall, SubagentCalls, SubagentCallState } from "@fleet-console/protocol/features/objectives/shared/records/types";

/** 레코드에 남기는 최근 호출 수. 넘치면 끝난 것부터 밀려나고 횟수는 `total` 이 계속 센다. */
const RECENT_CALLS = 12;
/** 최근 목록에서 밀려난 뒤에도 같은 서브에이전트를 두 번 세지 않으려고 남기는 id 수. */
const OLDER_IDS = 500;
/** 한꺼번에 부른 서브에이전트를 레코드 쓰기 한 번으로 모으는 시간. */
const REPORT_DELAY_MS = 500;

/**
 * 세션이 부른 서브에이전트를 세 CLI 에서 같은 모양으로 모은다. 호출 사실과 CLI 가 말한 상태만 적는다.
 *
 * 채팅 저널에서 다시 세지 않는 이유는 저널이 상한(2,000줄)에서 앞을 버리고 재기동 뒤에는 채팅을 열어야 생기기 때문이다.
 * 대신 `report` 가 세션 레코드에 남기고 다음 프로세스가 `initial` 로 이어받는다.
 */
export class SubagentLedger {
  private total: number;
  private recent: SubagentCall[];
  private older: string[];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 실행 목록(`tasks`)에 한 번이라도 있던 것 — 목록에서 빠지면 더는 실행 중이라 말할 수 없다. */
  private readonly listed = new Set<string>();

  constructor(initial: SubagentCalls | null, private readonly clean: (text: string) => string, private readonly report: (calls: SubagentCalls) => void) {
    this.total = initial?.total ?? 0;
    this.recent = [...initial?.recent ?? []];
    this.older = [...initial?.older ?? []];
    // 지난 프로세스의 자식은 이미 없다.
    this.forgetRunning(() => true);
  }

  observe(event: RuntimeEvent): void {
    if (event.kind === "task") {
      if (event.phase === "started") {
        // 서브에이전트가 다시 부른 것은 이 세션이 부른 것이 아니다.
        if (event.taskKind === "agent" && (event.depth ?? 1) <= 1) this.called(event.taskId, event.description, event.agent, true);
      } else if (event.phase === "ended" && event.outcome) this.settle(event.taskId, event.outcome);
    } else if (event.kind === "tasks") {
      const ids = new Set(event.tasks.map((task) => task.taskId));
      this.forgetRunning((id) => this.listed.has(id) && !ids.has(id));
      this.listed.clear();
      for (const id of ids) this.listed.add(id);
    } else if (event.kind === "subagent") {
      if (event.phase === "called") this.called(event.id, event.label, event.agent, event.running === true);
      else if (event.phase === "ended") this.settle(event.id, event.outcome);
      else if (this.older.includes(event.id) || this.recent.some((call) => call.id === event.id)) {
        this.recent = this.recent.filter((call) => call.id !== event.id);
        this.older = this.older.filter((id) => id !== event.id);
        this.total -= 1;
        this.changed();
      }
    }
  }

  /** 자식이 닫혔다. 결말을 듣지 못한 것은 실행 중이라 말하지 않고, 결말을 지어내지도 않는다. */
  childClosed(): void {
    this.forgetRunning(() => true);
    this.listed.clear();
    this.flush();
  }

  private called(id: string, label: string | undefined, agent: string | undefined, running: boolean): void {
    const index = this.recent.findIndex((call) => call.id === id);
    if (index >= 0) {
      // 끝난 서브에이전트에 일을 더 시킨 것이다. 새 호출로 세지 않는다.
      if (running) this.setState(id, "running");
      return;
    }
    const name = label === undefined ? "" : this.clean(label);
    const type = agent === undefined ? "" : this.clean(agent);
    // 밀려났던 것을 다시 부르면 최근 목록으로만 돌아온다.
    if (this.older.includes(id)) this.older = this.older.filter((held) => held !== id);
    else this.total += 1;
    this.recent.push({ id, at: Date.now(), ...(name ? { label: name } : {}), ...(type ? { agent: type } : {}), ...(running ? { state: "running" as const } : {}) });
    if (this.recent.length > RECENT_CALLS) {
      const [evicted] = this.recent.splice(Math.max(0, this.recent.findIndex((call) => call.state !== "running")), 1);
      this.older = [...this.older, evicted!.id].slice(-OLDER_IDS);
    }
    this.changed();
  }

  private settle(id: string, outcome: "success" | "failed" | "cancelled"): void {
    // 먼저 들은 결말이 맞다 — 끝난 뒤 자리를 닫는 소식이 완료를 중지로 바꾸지 않는다.
    const state = this.recent.find((call) => call.id === id)?.state;
    if (state !== undefined && state !== "running") return;
    this.setState(id, outcome === "success" ? "completed" : outcome === "failed" ? "failed" : "stopped");
  }

  private setState(id: string, state: SubagentCallState): void {
    const index = this.recent.findIndex((call) => call.id === id);
    if (index < 0 || this.recent[index]!.state === state) return;
    this.recent[index] = { ...this.recent[index]!, state };
    this.changed();
  }

  private forgetRunning(gone: (id: string) => boolean): void {
    if (!this.recent.some((call) => call.state === "running" && gone(call.id))) return;
    this.recent = this.recent.map(({ state, ...call }) => state === undefined || (state === "running" && gone(call.id)) ? call : { ...call, state });
    this.changed();
  }

  private changed(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), REPORT_DELAY_MS);
    this.timer.unref?.();
  }

  private flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.report({ total: this.total, recent: [...this.recent], ...(this.older.length ? { older: [...this.older] } : {}) });
  }
}
