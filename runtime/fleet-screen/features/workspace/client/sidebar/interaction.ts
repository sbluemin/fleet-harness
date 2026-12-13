export type SideBarObjectiveAction =
  | "rename"
  | "assign-group";

interface PendingObjectiveAction {
  readonly objectiveId: string;
  readonly action: SideBarObjectiveAction;
}

type ObjectiveActionListener = (request: PendingObjectiveAction) => boolean;

let pendingRequest: PendingObjectiveAction | null = null;
const listeners = new Set<ObjectiveActionListener>();

export function requestSideBarObjectiveAction(objectiveId: string, action: SideBarObjectiveAction): void {
  pendingRequest = { objectiveId, action };
  notifyListeners();
}

export function subscribeSideBarObjectiveAction(listener: ObjectiveActionListener): () => void {
  listeners.add(listener);
  notifyListener(listener);
  return () => listeners.delete(listener);
}

function notifyListeners(): void {
  for (const listener of listeners) {
    if (notifyListener(listener)) return;
  }
}

function notifyListener(listener: ObjectiveActionListener): boolean {
  if (pendingRequest === null || !listener(pendingRequest)) return false;
  pendingRequest = null;
  return true;
}
