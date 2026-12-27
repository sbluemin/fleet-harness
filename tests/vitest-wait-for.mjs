import { vi } from "vitest";

// Vitest 4.1 gives waitFor its own 1s limit, independent of testTimeout.
// Allow slow CI workers more time without advancing fake clocks any further.
const waitFor = vi.waitFor;
vi.waitFor = (callback, options) => {
  if (vi.isFakeTimers() || typeof options === "number" || options?.timeout !== undefined) {
    return waitFor(callback, options);
  }
  return waitFor(callback, { ...options, timeout: 5_000 });
};
