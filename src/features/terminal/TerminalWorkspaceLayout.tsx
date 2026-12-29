import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { PointerMenu, type PointerMenuTarget } from "../workspace/PointerMenu";
import type { TerminalExitOptions } from "./TerminalPane";
import type { TerminalGroup } from "./terminalWorkspaceActions";
import type { LayoutNode, TerminalSession } from "./terminalTypes";
import { getLayoutGeometry, getMinimumTerminalLayoutWidth, terminalMenuItems, type LayoutDividerInfo, type LayoutRect } from "./terminalLayoutTree";
import { StableTerminalPane } from "./StableTerminalPane";
import { TiledTerminalFrame, type SpacePaneDrag } from "./TiledTerminalFrame";
import { useOrbitWorkspace, useTerminalLayoutMode } from "./orbit/OrbitWorkspace";
import "./terminal-space-base.css";

const TerminalPane = lazy(() => import("./TerminalPane"));

type TerminalWorkspaceLayoutProps = {
  layout: LayoutNode | null;
  focusedTerminalId: string | null;
  terminals: TerminalSession[];
  visibleTerminalIds: string[];
  /** True while saved terminals are still being added after an app start. */
  restoringTerminals?: boolean;
  workspaceId: string;
  onDockToTiledLayout: (sessionId: string, edge: "left" | "right" | "top" | "bottom") => void;
  onModeState: (mode: "tiled" | "floating", setMode: (mode: "tiled" | "floating") => void, workspaceId: string) => void;
  activeTerminalId: string | null;
  onLinkHint?: (message: string) => void;
  onNotice?: (message: string) => void;
  onFocus: (sessionId: string) => void;
  onExit: (sessionId: string, options?: TerminalExitOptions) => void;
  onClose: (sessionId: string) => void;
  onMove: (sourceId: string, targetId: string) => void;
  onResize: (splitId: string, ratio: number) => void;
  groups: TerminalGroup[];
  activeGroupId: string;
  editingTerminalId: string | null;
  terminalNameDraft: string;
  nameInputRef: React.RefObject<HTMLInputElement | null>;
  onBeginRename: (terminal: TerminalSession) => void;
  onChangeRenameDraft: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
  onRenameTerminalGroup?: (workspaceId: string, groupId: string, name: string) => void;
  onMoveToGroup: (sessionId: string, groupId: string) => void;
  onSplit: (terminalId: string) => void;
  onToggleFocus: (terminalId: string) => void;
};

export function TerminalWorkspaceLayout({ layout, focusedTerminalId, terminals, visibleTerminalIds, restoringTerminals = false, workspaceId, onModeState, activeTerminalId, onLinkHint, onNotice, onFocus, onExit, onClose, onMove, onResize, groups, activeGroupId, editingTerminalId, terminalNameDraft, nameInputRef, onBeginRename, onChangeRenameDraft, onSaveRename, onCancelRename, onRenameTerminalGroup, onMoveToGroup, onSplit, onToggleFocus }: TerminalWorkspaceLayoutProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const scrollportRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef(new Map<string, HTMLDivElement>());
  const paneDragRef = useRef<SpacePaneDrag | null>(null);
  const [draggingPaneId, setDraggingPaneId] = useState<string | null>(null);
  const [dropTargetPaneId, setDropTargetPaneId] = useState<string | null>(null);
  const { mode: spaceMode } = useTerminalLayoutMode({ workspaceId, groups, activeGroupId, onModeState });
  const spaceActive = spaceMode === "floating" && !focusedTerminalId;

  const tiledAllTerminals = !focusedTerminalId && spaceMode === "tiled" && Boolean(layout);
  const minimumTiledWidth = layout ? getMinimumTerminalLayoutWidth(layout) : 0;
  const [scrollportWidth, setScrollportWidth] = useState(0);
  useLayoutEffect(() => {
    const scrollport = scrollportRef.current;
    if (!scrollport) return;
    const measure = () => {
      if (scrollport.clientWidth > 0) setScrollportWidth(scrollport.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scrollport);
    return () => observer.disconnect();
  }, []);
  const tiledSurfaceWidth = scrollportWidth > 0 ? Math.max(scrollportWidth, minimumTiledWidth) : undefined;
  const geometry = useMemo(() => {
    if (focusedTerminalId && visibleTerminalIds.includes(focusedTerminalId)) return { panes: new Map([[focusedTerminalId, { x: 0, y: 0, width: 100, height: 100 }]]), dividers: [] };
    if (spaceActive) return { panes: new Map<string, LayoutRect>(), dividers: [] };
    if (layout) return getLayoutGeometry(layout, tiledSurfaceWidth);
    const panes = new Map<string, LayoutRect>();
    if (activeTerminalId) panes.set(activeTerminalId, { x: 0, y: 0, width: 100, height: 100 });
    return { panes, dividers: [] };
  }, [activeTerminalId, focusedTerminalId, spaceMode, spaceActive, layout, tiledSurfaceWidth, visibleTerminalIds.join("\u0000")]);

  const activePaneVisible = Boolean(activeTerminalId && geometry.panes.has(activeTerminalId));
  useEffect(() => {
    const scrollport = scrollportRef.current;
    if (!scrollport || !tiledAllTerminals || !activeTerminalId || !activePaneVisible) return;
    const revealActivePane = () => {
      const pane = paneRefs.current.get(activeTerminalId);
      if (!pane) return;
      const viewport = scrollport.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      if (bounds.left < viewport.left) scrollport.scrollBy({ left: bounds.left - viewport.left, behavior: "smooth" });
      else if (bounds.right > viewport.right) scrollport.scrollBy({ left: bounds.right - viewport.right, behavior: "smooth" });
    };
    const frameId = window.requestAnimationFrame(revealActivePane);
    const observer = new ResizeObserver(() => window.requestAnimationFrame(revealActivePane));
    observer.observe(scrollport);
    return () => {
      window.cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [activeTerminalId, activePaneVisible, tiledAllTerminals]);

  const findPaneAtPoint = (clientX: number, clientY: number, sourceId: string) => {
    for (const [paneId, pane] of paneRefs.current) {
      if (paneId === sourceId || !geometry.panes.has(paneId)) continue;
      const bounds = pane.getBoundingClientRect();
      if (clientX >= bounds.left && clientX <= bounds.right && clientY >= bounds.top && clientY <= bounds.bottom) return paneId;
    }
    return null;
  };
  const finishPaneDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = paneDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const targetId = drag.started ? findPaneAtPoint(event.clientX, event.clientY, drag.sourceId) : null;
    paneDragRef.current = null;
    setDraggingPaneId(null);
    setDropTargetPaneId(null);
    if (drag.started && targetId) onMove(drag.sourceId, targetId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const [paneMenu, setPaneMenu] = useState<PointerMenuTarget | null>(null);
  const closePaneMenu = useCallback(() => setPaneMenu(null), []);
  const openPaneMenu = useCallback((terminal: TerminalSession, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const currentGroup = groups.find((group) => group.terminalIds.includes(terminal.id))?.id ?? activeGroupId;
    setPaneMenu({
      x: event.clientX,
      y: event.clientY,
      label: `${terminal.name} actions`,
      items: terminalMenuItems(groups.filter((group) => group.id !== currentGroup), {
        onRename: () => onBeginRename(terminal),
        onMove: (groupId) => onMoveToGroup(terminal.id, groupId),
        onSplit: () => onSplit(terminal.id),
        onClose: () => onClose(terminal.id),
      }),
    });
  }, [groups, activeGroupId, onBeginRename, onMoveToGroup, onSplit, onClose]);

  const orbit = useOrbitWorkspace({
    active: spaceActive,
    workspaceId,
    terminals,
    groups,
    restoring: restoringTerminals,
    surfaceRef,
    editingTerminalId,
    terminalNameDraft,
    nameInputRef,
    onBeginRename,
    onChangeRenameDraft,
    onSaveRename,
    onCancelRename,
    onRenameTerminalGroup,
    onLinkHint,
    openPaneMenu,
  });

  return <div
    className={`terminal-layout-scrollport${tiledAllTerminals ? " is-tiled" : ""}${spaceActive ? " is-space" : ""}`}
    ref={(element) => { scrollportRef.current = element; }}
  >
    <PointerMenu target={paneMenu} onClose={closePaneMenu} />
    <div
      className={`terminal-layout-surface${spaceMode === "floating" ? " floating-terminal-canvas" : ""}${tiledAllTerminals ? " tiled-scroll-canvas" : ""}`}
      style={tiledAllTerminals ? { "--terminal-layout-min-width": `${minimumTiledWidth}px` } as CSSProperties : undefined}
      ref={(element) => { surfaceRef.current = element; }}
      data-mode={spaceMode}
      data-pane-dragging={draggingPaneId ? "true" : undefined}
    >
      {spaceActive && orbit.view}
      {terminals.map((terminal) => {
        const paneRect = geometry.panes.get(terminal.id);
        const orbitOpen = spaceActive && orbit.openId === terminal.id;
        const terminalPane = <Suspense key={terminal.id} fallback={<div className="terminal-placeholder">Loading terminal…</div>}>
          <TerminalPane
            sessionId={terminal.id}
            shell={terminal.shell}
            profileId={terminal.profileId}
            workingDirectory={terminal.workingDirectory}
            startCommand={terminal.startCommand}
            focusOnStart={terminal.focusOnStart}
            active={spaceActive ? orbitOpen : terminal.id === activeTerminalId}
            visible={spaceActive ? orbitOpen : Boolean(paneRect)}
            detail={spaceActive ? (orbitOpen ? "near" : "far") : undefined}
            interactive={spaceActive ? orbitOpen : undefined}
            renaming={editingTerminalId === terminal.id}
            onLinkHint={onLinkHint}
            onNotice={onNotice}
            onFocus={onFocus}
            onExit={onExit}
          />
        </Suspense>;
        return <StableTerminalPane key={terminal.id} pane={terminalPane}>
          {(slot) => spaceActive
            ? <div className="orbit-pane-parking" data-orbit-parking={terminal.id} hidden>{slot}</div>
            : <TiledTerminalFrame
              key={terminal.id}
              terminal={terminal}
              mode={spaceMode}
              paneRect={paneRect}
              hasLayout={Boolean(layout)}
              focusedTerminalId={focusedTerminalId}
              activeTerminalId={activeTerminalId}
              visibleTerminalIds={visibleTerminalIds}
              editingTerminalId={editingTerminalId}
              terminalNameDraft={terminalNameDraft}
              nameInputRef={nameInputRef}
              paneRefs={paneRefs}
              paneDragRef={paneDragRef}
              draggingPaneId={draggingPaneId}
              dropTargetPaneId={dropTargetPaneId}
              setDraggingPaneId={setDraggingPaneId}
              setDropTargetPaneId={setDropTargetPaneId}
              findPaneAtPoint={findPaneAtPoint}
              finishPaneDrag={finishPaneDrag}
              onOpenPaneMenu={openPaneMenu}
              onFocus={onFocus}
              onClose={onClose}
              onToggleFocus={onToggleFocus}
              onBeginRename={onBeginRename}
              onChangeRenameDraft={onChangeRenameDraft}
              onSaveRename={onSaveRename}
              onCancelRename={onCancelRename}
            >{slot}</TiledTerminalFrame>}
        </StableTerminalPane>;
      })}
      {!spaceActive && geometry.dividers.map((divider) => <LayoutDivider key={divider.id} divider={divider} surfaceRef={surfaceRef} onResize={onResize} />)}
    </div>
  </div>;
}

function LayoutDivider({ divider, surfaceRef, onResize }: { divider: LayoutDividerInfo; surfaceRef: React.RefObject<HTMLDivElement | null>; onResize: (splitId: string, ratio: number) => void }) {
  const style: CSSProperties = divider.direction === "horizontal"
    ? { left: `calc(${divider.rect.x + divider.rect.width * divider.ratio}% - 3px)`, top: `${divider.rect.y}%`, width: 6, height: `${divider.rect.height}%` }
    : { left: `${divider.rect.x}%`, top: `calc(${divider.rect.y + divider.rect.height * divider.ratio}% - 3px)`, width: `${divider.rect.width}%`, height: 6 };
  const updateRatio = (event: React.PointerEvent<HTMLDivElement>) => {
    const surface = surfaceRef.current;
    if (!surface || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const bounds = surface.getBoundingClientRect();
    const ratio = divider.direction === "horizontal"
      ? ((event.clientX - bounds.left) / bounds.width * 100 - divider.rect.x) / divider.rect.width
      : ((event.clientY - bounds.top) / bounds.height * 100 - divider.rect.y) / divider.rect.height;
    onResize(divider.id, Math.max(0.15, Math.min(0.85, ratio)));
  };
  return <div
    className={`layout-divider ${divider.direction}`}
    style={style}
    role="separator"
    aria-orientation={divider.direction === "horizontal" ? "vertical" : "horizontal"}
    aria-label="Resize terminal panes"
    onPointerDown={(event) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      updateRatio(event);
    }}
    onPointerMove={updateRatio}
    onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onPointerCancel={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
  />;
}
