/** 제독이 말하는 대상. 사령관·태스크포스·목표 중 하나를 가리킨다. */
export interface MachineJumpTarget {
  readonly commodoreId?: string | null | undefined;
  readonly taskforceId?: string | undefined;
  readonly objectiveId?: string | undefined;
}

let port: ((target: MachineJumpTarget) => boolean) | null = null;

/** 제독과 서버 목록을 함께 아는 자리에서 한 번 잇는다. */
export function bindMachineJump(next: (target: MachineJumpTarget) => boolean): () => void {
  port = next;
  return () => { if (port === next) port = null; };
}

/** 대상이 지금 보는 콘솔이 아닌 다른 머신에 있으면 그 머신으로 건너가 연다. 아니면 false이고, 부른 쪽이 이 자리에서 연다. */
export function jumpToMachine(target: MachineJumpTarget): boolean {
  return port?.(target) ?? false;
}
