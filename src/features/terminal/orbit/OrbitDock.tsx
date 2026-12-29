import type { OrbitCardData } from "./orbitTypes";
import { DockToTopIcon, NorthEastIcon, SouthWestIcon } from "./orbitIcons";

type Props = {
  cards: readonly OrbitCardData[];
  onRestore(id: string): void;
  onToggleIdle(): void;
};

export function OrbitDock({ cards, onRestore, onToggleIdle }: Props) {
  const minimized = cards.filter((card) => card.minimized);
  const hasIdleOrbit = cards.some((card) => !card.minimized && (card.status === "idle" || card.status === "done"));
  return <section className="orbit-dock" aria-label="Minimised terminals">
    <div className="orbit-dock-row">
      <div className="orbit-dock-left">
        <div className="orbit-dock-title">
          <DockToTopIcon />
          <span>Minimised (<span className="orbit-tabular">{minimized.length}</span>)</span>
        </div>
        <div className="orbit-dock-items">
          {minimized.length === 0
            ? <span className="orbit-dock-empty">No minimised terminals</span>
            : minimized.map((card) => <button key={card.id} type="button" className="orbit-dock-chip" data-orbit-dock-chip={card.id} onClick={() => onRestore(card.id)} title={`Restore ${card.name}`}>
              <span className="orbit-dot" data-status={card.status} aria-hidden="true" />
              <span className="orbit-dock-chip-name">{card.name}</span>
              {card.time && <span className="orbit-dock-time">{card.time}</span>}
              <SouthWestIcon />
            </button>)}
        </div>
      </div>
      <div className="orbit-dock-right">
        <button type="button" className="orbit-dock-toggle" onClick={onToggleIdle} title={hasIdleOrbit ? "Minimise idle terminals" : "Restore idle terminals"}>
          {hasIdleOrbit ? <NorthEastIcon /> : <SouthWestIcon />}
          <span>{hasIdleOrbit ? "Minimise idle" : "Restore idle"}</span>
        </button>
        <span className="orbit-dock-hint">Drag · Release to return to orbit</span>
      </div>
    </div>
  </section>;
}
