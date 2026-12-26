/** Long enough for a person to sign in between turns, short enough that a forgotten claim frees itself. */
const IDLE_MS = 10 * 60_000;

interface Holder {
  readonly owner: string;
  readonly participant: string;
  readonly label: string;
}

type Claim =
  | { readonly held: true; readonly entered: boolean; readonly previous?: string }
  | { readonly held: false; readonly holder: string; readonly retryAfterSeconds: number };

/**
 * Exclusive claim on the one Chrome group that every commodore can use.
 * An expired claim stays with its holder until someone else asks, so nothing is interrupted without contention.
 */
export function createChromeSharedGroup() {
  let lease: (Holder & { expiresAt: number }) | null = null;
  // Only a participant refused by this host can follow that specific occupancy.
  const conflicts = new Map<string, { owner: string; at: number }>();
  // Participants whose claim was taken over. They must choose a group again before any other call,
  // because falling back to their own group would open a second copy of what the new holder is using.
  const lost = new Map<string, string>();
  const holds = (participant: string) => lease?.participant === participant;

  return {
    holds,
    lost: (participant: string) => lost.has(participant),

    notice(participant: string, at: number) {
      const conflict = conflicts.get(participant);
      if (!conflict || at < conflict.at || Date.now() - at > IDLE_MS) return null;
      return !lease || lease.expiresAt <= Date.now();
    },

    claim(caller: Holder): Claim {
      const now = Date.now();
      const current = lease;
      if (current && !holds(caller.participant) && current.expiresAt > now) {
        if (!conflicts.has(caller.participant)) {
          conflicts.set(caller.participant, { owner: caller.owner, at: now });
        }
        return { held: false, holder: current.label, retryAfterSeconds: Math.ceil((current.expiresAt - now) / 1000) };
      }
      const entered = !holds(caller.participant);
      const previous = entered ? current : null;
      if (previous) lost.set(previous.participant, previous.owner);
      lost.delete(caller.participant);
      // A new occupation invalidates every earlier notice, including on rapid reacquisition.
      if (entered) conflicts.clear();
      lease = { owner: caller.owner, participant: caller.participant, label: caller.label, expiresAt: now + IDLE_MS };
      return { held: true, entered, ...(previous ? { previous: previous.participant } : {}) };
    },

    renew(participant: string): void {
      if (lease && holds(participant)) lease.expiresAt = Date.now() + IDLE_MS;
    },

    /** The session ended, but its conversation may resume. Others can take over from now on. */
    expire(participant: string): void {
      conflicts.delete(participant);
      if (lease && holds(participant)) lease.expiresAt = 0;
    },

    giveBack(participant: string): void {
      lost.delete(participant);
      if (holds(participant)) lease = null;
    },

    /** A deleted owner or participant never comes back. Returns the holder it removed. */
    forget(id: string): string | null {
      for (const [participant, conflict] of conflicts) {
        if (participant === id || conflict.owner === id) conflicts.delete(participant);
      }
      for (const [participant, owner] of lost) if (participant === id || owner === id) lost.delete(participant);
      if (!lease || (lease.owner !== id && lease.participant !== id)) return null;
      const { participant } = lease;
      lease = null;
      return participant;
    },
  };
}
