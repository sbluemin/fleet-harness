import { HOME_CONNECTION_ID } from "./connection-registry.js";

interface StartupTarget {
  readonly key: string;
  readonly distro: string;
}

export interface StartupChoices {
  readonly distros: readonly string[];
  readonly reason?: "missing" | "failed";
}

interface WindowsStartup {
  readonly remembered: string | null;
  readonly targets: () => Promise<readonly StartupTarget[]>;
  /** -1 is this computer, null cancels. No renderer-provided key is ever used to start a distribution. */
  readonly choose: (choices: StartupChoices) => Promise<number | null>;
  readonly start: (target: StartupTarget) => Promise<string>;
  readonly remember: (key: string) => void;
  readonly closing: () => boolean;
}

/** A saved choice is scoped to one registration, never a distribution name or the last viewed remote. */
export async function chooseWindowsStartup(deps: WindowsStartup): Promise<string | null> {
  let key = deps.remembered;
  if (key === HOME_CONNECTION_ID) return HOME_CONNECTION_ID;
  let reason: StartupChoices["reason"] = key ? "missing" : undefined;
  while (!deps.closing()) {
    const targets = await deps.targets();
    if (deps.closing()) return null;
    if (!targets.length) return reason ? HOME_CONNECTION_ID : null;
    let target = targets.find(candidate => candidate.key === key);
    if (!target) {
      const index = await deps.choose({ distros: targets.map(candidate => candidate.distro), ...(reason ? { reason } : {}) });
      if (index === null || deps.closing()) return null;
      if (index === -1) {
        deps.remember(HOME_CONNECTION_ID);
        return HOME_CONNECTION_ID;
      }
      target = targets[index];
      if (!Number.isInteger(index) || !target) return null;
    }
    try {
      const id = await deps.start(target);
      if (deps.closing()) return null;
      deps.remember(target.key);
      return id;
    } catch {
      // A failed remembered start must leave a way back without retrying it automatically.
      key = null;
      reason = "failed";
    }
  }
  return null;
}
