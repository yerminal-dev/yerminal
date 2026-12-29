import { useEffect, useRef } from "react";

/** Asks the app to show Settings > MCPs, from places that sit far from the Settings dialog. */
const OPEN_MCPS_EVENT = "yerminal:open-mcps";

export function requestOpenMcps() {
  window.dispatchEvent(new Event(OPEN_MCPS_EVENT));
}

export function useOpenMcps(open: () => void) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(OPEN_MCPS_EVENT, listener);
    return () => window.removeEventListener(OPEN_MCPS_EVENT, listener);
  }, []);
}
