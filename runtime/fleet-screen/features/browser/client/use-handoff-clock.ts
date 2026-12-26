import { useEffect, useState } from "react";

export function useHandoffClock(expiresAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (expiresAt === undefined) return;
    let timer: number | null = null;
    const stop = (): void => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const sync = (): void => {
      const current = Date.now();
      setNow(current);
      if (current >= expiresAt || document.visibilityState === "hidden") {
        stop();
        return;
      }
      if (timer === null) {
        timer = window.setInterval(() => {
          const next = Date.now();
          setNow(next);
          if (next >= expiresAt) stop();
        }, 1_000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [expiresAt]);

  return now;
}
