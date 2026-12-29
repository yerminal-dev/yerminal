import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { OrbitCardData, OrbitChoice, OrbitEngine, OrbitPrefs, OrbitSize } from "./orbitTypes";
import { OrbitControls } from "./OrbitControls";
import { OrbitDock } from "./OrbitDock";
import { OrbitStage } from "./OrbitStage";
import type { OrbitZoomCommands } from "./useOrbitCamera";
import { OrbitTerminalDialog, type OrbitRename } from "./OrbitTerminalDialog";
import { ORBIT_SELECTION_EVENTS, blockOrbitSelection } from "./orbitSelection";
import "./orbit-view.css";

type Props = {
  cards: readonly OrbitCardData[];
  groupNames?: Readonly<Record<string, string>>;
  ungroupedGroupId?: string;
  engine: OrbitEngine;
  prefs: OrbitPrefs;
  openId: string | null;
  onOpen(id: string): void;
  onCloseDialog(): void;
  onPrefsChange(next: OrbitPrefs): void;
  onToggleIdle(): void;
  onChoice(id: string, choice: OrbitChoice): void;
  onCardMenu(id: string, event: React.MouseEvent): void;
  onBeginRename?(id: string): void;
  onRenameGroup?(groupId: string, name: string): void;
  terminalSlot: ReactNode;
  rename?: OrbitRename;
};

export function OrbitView({ cards, groupNames, ungroupedGroupId, engine, prefs, openId, onOpen, onCloseDialog, onPrefsChange, onToggleIdle, onChoice, onCardMenu, onBeginRename, onRenameGroup, terminalSlot, rename }: Props) {
  const [stageSize, setStageSize] = useState<OrbitSize>({ width: 0, height: 0 });
  const orbiting = cards.filter((card) => !card.minimized);
  const openCard = openId ? cards.find((card) => card.id === openId) ?? null : null;
  const zoom = prefs.zoom ?? 1;
  const [zoomResetToken, setZoomResetToken] = useState(0);
  const onZoomChange = useCallback((next: number) => onPrefsChange({ ...prefs, zoom: next }), [prefs, onPrefsChange]);
  const zoomCommandsRef = useRef<OrbitZoomCommands | null>(null);
  const onZoomStep = useCallback((direction: 1 | -1) => zoomCommandsRef.current?.step(direction), []);
  const onResetZoom = useCallback(() => {
    setZoomResetToken((value) => value + 1);
    onPrefsChange({ ...prefs, zoom: 1 });
  }, [prefs, onPrefsChange]);

  const minimize = useCallback((id: string) => {
    if (prefs.minimizedIds.includes(id)) return;
    onPrefsChange({ ...prefs, minimizedIds: [...prefs.minimizedIds, id] });
  }, [prefs, onPrefsChange]);
  const restore = useCallback((id: string) => {
    if (!prefs.minimizedIds.includes(id)) return;
    onPrefsChange({ ...prefs, minimizedIds: prefs.minimizedIds.filter((item) => item !== id) });
  }, [prefs, onPrefsChange]);
  const minimizeAndClose = useCallback((id: string) => {
    minimize(id);
    onCloseDialog();
  }, [minimize, onCloseDialog]);
  const jump = useCallback((id: string) => {
    const target = cards.find((card) => card.id === id);
    if (target?.minimized) restore(id);
    onOpen(id);
  }, [cards, restore, onOpen]);

  const viewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = viewRef.current;
    for (const type of ORBIT_SELECTION_EVENTS) view?.addEventListener(type, blockOrbitSelection);
    return () => { for (const type of ORBIT_SELECTION_EVENTS) view?.removeEventListener(type, blockOrbitSelection); };
  }, []);

  return <div ref={viewRef} className="orbit-view">
    <OrbitDock cards={cards} onRestore={restore} onToggleIdle={onToggleIdle} />
    <OrbitStage
      cards={cards}
      groupNames={groupNames}
      ungroupedGroupId={ungroupedGroupId}
      engine={engine}
      prefs={prefs}
      openId={openId}
      onOpen={onOpen}
      onChoice={onChoice}
      onCardMenu={onCardMenu}
      onMinimize={minimize}
      onRenameGroup={onRenameGroup}
      onStageSize={setStageSize}
      zoom={zoom}
      onZoomChange={onZoomChange}
      zoomResetToken={zoomResetToken}
      zoomCommandsRef={zoomCommandsRef}
      controls={<OrbitControls terminalCount={cards.length} orbitCount={orbiting.length} prefs={prefs} onPrefsChange={onPrefsChange} zoom={zoom} onZoomStep={onZoomStep} onResetZoom={onResetZoom} />}
    />
    {openCard && <OrbitTerminalDialog
      card={openCard}
      cards={cards}
      stageHeight={stageSize.height}
      terminalSlot={terminalSlot}
      rename={rename?.id === openCard.id ? rename : undefined}
      onBeginRename={onBeginRename}
      onJump={jump}
      onMinimize={minimizeAndClose}
      onClose={onCloseDialog}
      onChoice={onChoice}
    />}
  </div>;
}
