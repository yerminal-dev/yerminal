import type { OrbitPrefs, OrbitSpeed } from "./orbitTypes";
import { PauseIcon, PlayArrowIcon } from "./orbitIcons";

type Props = {
  terminalCount: number;
  orbitCount: number;
  prefs: OrbitPrefs;
  onPrefsChange(next: OrbitPrefs): void;
};

export function OrbitControls({ terminalCount, orbitCount, prefs, onPrefsChange }: Props) {
  const nextSpeed: OrbitSpeed = prefs.speed === 1 ? 2 : prefs.speed === 2 ? 4 : 1;
  return <div className="orbit-controls">
    <div className="orbit-summary">
      <span className="orbit-summary-dot" aria-hidden="true" />
      <span>{`${terminalCount} ${terminalCount === 1 ? "terminal" : "terminals"} · ${orbitCount} in orbit`}</span>
    </div>
    <div className="orbit-control-pill">
      <button type="button" className="orbit-orbit-toggle" aria-pressed={prefs.running} title={prefs.running ? "Pause orbit" : "Resume orbit"} onClick={() => onPrefsChange({ ...prefs, running: !prefs.running })}>
        {prefs.running ? <PauseIcon /> : <PlayArrowIcon />}
        <span>Orbit</span>
      </button>
      <button type="button" className="orbit-speed" title="Orbit speed" onClick={() => onPrefsChange({ ...prefs, speed: nextSpeed })}>{prefs.speed}x</button>
    </div>
  </div>;
}
