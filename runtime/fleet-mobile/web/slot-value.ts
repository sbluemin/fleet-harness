import type { SlotValue } from "@fleet-console/screen/slots";

export interface MutableSlotValue<T> extends SlotValue<T> {
  set(next: T): void;
}

export function createSlotValue<T>(initial: T): MutableSlotValue<T> {
  let current = initial;
  const listeners = new Set<() => void>();

  return {
    get(): T {
      return current;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T): void {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

export function readonlySlotValue<T>(source: SlotValue<T>): SlotValue<T> {
  return {
    get: () => source.get(),
    subscribe: (listener) => source.subscribe(listener),
  };
}
