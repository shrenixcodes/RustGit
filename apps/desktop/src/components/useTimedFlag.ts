import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A boolean flag that turns itself back off after `durationMs`, clearing any
 * pending timer on re-trigger or unmount and ignoring triggers after unmount.
 */
export function useTimedFlag(durationMs: number = 1500): readonly [active: boolean, trigger: () => void] {
  const [active, setActive] = useState<boolean>(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef<boolean>(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, []);

  const trigger = useCallback((): void => {
    if (!mounted.current) return;
    setActive(true);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setActive(false);
    }, durationMs);
  }, [durationMs]);

  return [active, trigger] as const;
}
