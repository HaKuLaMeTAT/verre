import { useEffect, useState } from "react";
import { getDesktopChrome, subscribeDesktopChrome } from "~/lib/desktopChrome";

export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(Date.now());
    const update = () => {
      if (document.hidden || getDesktopChrome().hidden) {
        clearInterval(timer);
        timer = undefined;
      } else if (timer === undefined) {
        tick();
        timer = setInterval(tick, intervalMs);
      }
    };
    update();
    const unsubscribe = subscribeDesktopChrome(update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", update);
    };
  }, [intervalMs]);
  return now;
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}
