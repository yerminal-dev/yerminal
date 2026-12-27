import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

function PaneSlot({ host }: { host: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { ref.current?.appendChild(host); }, [host]);
  return <div ref={ref} className="terminal-pane-slot" />;
}

/** Keeps one terminal DOM node alive while its frame changes between Split and Space. */
export function StableTerminalPane({ pane, children }: { pane: ReactNode; children: (slot: ReactNode) => ReactNode }) {
  const [host] = useState(() => Object.assign(document.createElement("div"), { className: "terminal-pane-slot" }));
  return <>{children(<PaneSlot host={host} />)}{createPortal(pane, host)}</>;
}
