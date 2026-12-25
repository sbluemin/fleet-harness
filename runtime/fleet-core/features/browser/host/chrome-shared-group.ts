/** Group identity for shared tabs. As their owner too, it keeps them out of any Objective's own cleanup. */
export const SHARED_CHROME_GROUP = "fleet:shared";

/** Long enough for a person to sign in between turns, short enough that a forgotten claim frees itself. */
const IDLE_MS = 10 * 60_000;

interface Holder {
  readonly owner: string;
  readonly participant: string;
  readonly label: string;
}

type Claim =
  | { readonly held: true; readonly previous?: string }
  | { readonly held: false; readonly holder: string; readonly retryAfterSeconds: number };

/**
 * Exclusive claim on the one Chrome group that every commodore can use.
 * An expired claim stays with its holder until someone else asks, so nothing is interrupted without contention.
 */
export function createChromeSharedGroup() {
  let lease: (Holder & { expiresAt: number }) | null = null;
  // Participants whose claim was taken over. They must choose a group again before any other call,
  // because falling back to their own group would open a second copy of what the new holder is using.
  const lost = new Map<string, string>();
  const holds = (participant: string) => lease?.participant === participant;

  return {
    holds,
    lost: (participant: string) => lost.has(participant),

    claim(caller: Holder): Claim {
      const now = Date.now();
      const current = lease;
      if (current && !holds(caller.participant) && current.expiresAt > now) {
        return { held: false, holder: current.label, retryAfterSeconds: Math.ceil((current.expiresAt - now) / 1000) };
      }
      const previous = current && !holds(caller.participant) ? current : null;
      if (previous) lost.set(previous.participant, previous.owner);
      lost.delete(caller.participant);
      lease = { owner: caller.owner, participant: caller.participant, label: caller.label, expiresAt: now + IDLE_MS };
      return { held: true, ...(previous ? { previous: previous.participant } : {}) };
    },

    renew(participant: string): void {
      if (lease && holds(participant)) lease.expiresAt = Date.now() + IDLE_MS;
    },

    /** The session ended, but its conversation may resume. Others can take over from now on. */
    expire(participant: string): void {
      if (lease && holds(participant)) lease.expiresAt = 0;
    },

    giveBack(participant: string): void {
      lost.delete(participant);
      if (holds(participant)) lease = null;
    },

    /** A deleted owner or participant never comes back. Returns the holder it removed. */
    forget(id: string): string | null {
      for (const [participant, owner] of lost) if (participant === id || owner === id) lost.delete(participant);
      if (!lease || (lease.owner !== id && lease.participant !== id)) return null;
      const { participant } = lease;
      lease = null;
      return participant;
    },
  };
}
