import type { SlotValue } from "./contract.js";

export interface MutableSlotValue<T> extends SlotValue<T> {
  set(next: T): void;
}

/**
 * Backing primitive for `SlotValue<T>`.
 * Preserves reference stability for `useSyncExternalStore` by notifying listeners
 * only when the value actually changes under `equals`.
 */
export function createSlotValue<T>(
  initial: T,
  equals: (a: T, b: T) => boolean = Object.is,
): MutableSlotValue<T> {
  let current = initial;
  const listeners = new Set<() => void>();

  return {
    get(): T {
      return current;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
      };
    },
    set(next: T): void {
      if (equals(current, next)) return;
      current = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}
