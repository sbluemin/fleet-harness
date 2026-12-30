// MIGRATION: 건너갈 머신이 없다. 부르는 곳을 지우고 이 파일을 지운다.
export interface MachineJumpTarget { readonly commodoreId?: string | null | undefined; readonly taskforceId?: string | undefined; readonly objectiveId?: string | undefined }
export const bindMachineJump = (_next: (target: MachineJumpTarget) => boolean): (() => void) => () => undefined;
export const jumpToMachine = (_target: MachineJumpTarget): boolean => false;
