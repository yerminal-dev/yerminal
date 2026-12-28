import { memo, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { OrbitCardData, OrbitChoice } from "./orbitTypes";
import { NorthEastIcon, OpenFullscreenIcon } from "./orbitIcons";

type Props = {
  card: OrbitCardData;
  parentName?: string;
  dimmed: boolean;
  dragging: boolean;
  onHoverChange(id: string, hovered: boolean): void;
  onOpen(id: string): void;
  onMinimize(id: string): void;
  onChoice(id: string, choice: OrbitChoice): void;
  onMenu(id: string, event: ReactMouseEvent): void;
  onPointerDown(card: OrbitCardData, event: ReactPointerEvent<HTMLElement>): void;
  onPointerMove(card: OrbitCardData, event: ReactPointerEvent<HTMLElement>): void;
  onPointerUp(card: OrbitCardData, event: ReactPointerEvent<HTMLElement>): void;
  onPointerCancel(card: OrbitCardData, event: ReactPointerEvent<HTMLElement>): void;
};

export const OrbitCard = memo(function OrbitCard({ card, parentName, dimmed, dragging, onHoverChange, onOpen, onMinimize, onChoice, onMenu, onPointerDown, onPointerMove, onPointerUp, onPointerCancel }: Props) {
  const className = "orbit-card" + (card.satellite ? " is-satellite" : "") + (dimmed ? " is-dimmed" : "") + (dragging ? " is-dragging" : "");
  const stop = (event: ReactMouseEvent) => event.stopPropagation();
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(card.id);
    }
  };
  const minimizeButton = <button type="button" className="orbit-card-min" title="Minimise" aria-label={`Minimise ${card.name}`} onClick={(event) => { stop(event); onMinimize(card.id); }}>
    <NorthEastIcon />
  </button>;
  return <article
    className={className}
    data-orbit-card-id={card.id}
    data-status={card.status}
    data-satellite={card.satellite ? "true" : undefined}
    aria-label={card.name}
    tabIndex={0}
    onPointerEnter={() => onHoverChange(card.id, true)}
    onPointerLeave={() => onHoverChange(card.id, false)}
    onPointerDown={(event) => onPointerDown(card, event)}
    onPointerMove={(event) => onPointerMove(card, event)}
    onPointerUp={(event) => onPointerUp(card, event)}
    onPointerCancel={(event) => onPointerCancel(card, event)}
    onClick={(event) => {
      if (event.target instanceof Element && event.target.closest("button")) return;
      onOpen(card.id);
    }}
    onContextMenu={(event) => {
      event.preventDefault();
      onMenu(card.id, event);
    }}
    onKeyDown={handleKeyDown}
  >
    {card.satellite
      ? <>
        <header className="orbit-card-header">
          <div className="orbit-card-header-left">
            <span className="orbit-dot" data-status={card.status} aria-hidden="true" />
            <h2 className="orbit-card-name">{card.name}</h2>
          </div>
          <div className="orbit-card-header-right">
            {card.time && <span className="orbit-status-text" data-status={card.status}>{card.time}</span>}
            {minimizeButton}
          </div>
        </header>
        <div className="orbit-card-sat-body">
          {parentName ? <span className="orbit-card-parent">{`↳ ${parentName}`}</span> : <span />}
          <span className="orbit-card-sat-open">Open</span>
        </div>
      </>
      : <>
        <header className="orbit-card-header">
          <div className="orbit-card-header-left">
            <span className="orbit-dot" data-status={card.status} aria-hidden="true" />
            <div className="orbit-card-titles">
              <h2 className="orbit-card-name">{card.name}</h2>
              {(card.role || card.childCount > 0) && <div className="orbit-card-role-row">
                {card.role && <span className="orbit-card-role">{card.role}</span>}
                {card.childCount > 0 && <span className="orbit-card-subs">{`· ${card.childCount} sub`}</span>}
              </div>}
            </div>
          </div>
          <div className="orbit-card-header-right">
            {card.time && <span className="orbit-status-text" data-status={card.status}>{card.time}</span>}
            {minimizeButton}
          </div>
        </header>
        <div className="orbit-card-body">
          {card.task && <p className="orbit-card-task">{card.task}</p>}
          <div className="orbit-card-footer-row">
            <span className="orbit-card-open"><OpenFullscreenIcon /><span>Open terminal</span></span>
            <span className="orbit-card-lines">{`${card.lineCount} lines`}</span>
          </div>
        </div>
        {card.status === "waiting" && card.choices.length >= 2 && card.choices.length <= 4 && <footer className="orbit-card-choices">
          {card.choices.map((choice, index) => <button key={`${choice.input}-${index}`} type="button" className="orbit-choice" onClick={(event) => { stop(event); onChoice(card.id, choice); }}>{`${choice.input}. ${choice.label}`}</button>)}
        </footer>}
      </>}
  </article>;
});
