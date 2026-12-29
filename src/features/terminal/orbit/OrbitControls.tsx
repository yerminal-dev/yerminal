import { clampOrbitZoom, ORBIT_ZOOM_STEP } from "./orbitCamera";
import type { OrbitPrefs, OrbitSpeed } from "./orbitTypes";
import { PauseIcon, PlayArrowIcon } from "./orbitIcons";

type Props = {
  terminalCount: number;
  orbitCount: number;
  prefs: OrbitPrefs;
  onPrefsChange(next: OrbitPrefs): void;
  zoom?: number;
  onZoomChange?(zoom: number): void;
  onResetZoom?(): void;
};

export function OrbitControls({ terminalCount, orbitCount, prefs, onPrefsChange, zoom: zoomProp, onZoomChange, onResetZoom }: Props) {
  const nextSpeed: OrbitSpeed = prefs.speed === 1 ? 2 : prefs.speed === 2 ? 4 : 1;
  const zoom = clampOrbitZoom(zoomProp ?? prefs.zoom ?? 1);
  const percent = Math.round(zoom * 100);
  const setZoom = (next: number) => {
    const clamped = clampOrbitZoom(next);
    if (onZoomChange) onZoomChange(clamped);
    else onPrefsChange({ ...prefs, zoom: clamped });
  };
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
    <div className="orbit-control-pill orbit-zoom-pill" role="group" aria-label="Orbit zoom">
      <button type="button" className="orbit-zoom-step" aria-label="Zoom out" title="Zoom out" onClick={() => setZoom(zoom / ORBIT_ZOOM_STEP)}>-</button>
      <button type="button" className="orbit-zoom-percent orbit-tabular" aria-label={`Reset zoom to 100% (${percent}%)`} title="Reset zoom to 100%" onClick={() => onResetZoom ? onResetZoom() : setZoom(1)}>{percent}%</button>
      <button type="button" className="orbit-zoom-step" aria-label="Zoom in" title="Zoom in" onClick={() => setZoom(zoom * ORBIT_ZOOM_STEP)}>+</button>
    </div>
  </div>;
}
