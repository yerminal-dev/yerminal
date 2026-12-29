import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { PointerMenu, type PointerMenuTarget } from "../workspace/PointerMenu";
import type { TerminalExitOptions } from "./TerminalPane";
import type { TerminalGroup } from "./terminalWorkspaceActions";
import type { LayoutNode, TerminalSession } from "./terminalTypes";
import { getLayoutGeometry, getMinimumTerminalLayoutWidth, terminalMenuItems, type LayoutDividerInfo, type LayoutRect } from "./terminalLayoutTree";
import { SpaceChrome } from "./space/SpaceChrome";
import { SpaceCardFrame } from "./space/SpaceCardFrame";
import { SpaceFrameMinimap } from "./space/SpaceFrameMinimap";
import { spaceCardState } from "./space/spaceCardText";
import { SpaceScene } from "./space/SpaceScene";
import { buildSceneModel } from "./space/spaceSceneModel";
import { useTerminalSpace } from "./space/useTerminalSpace";
import { useSpaceViewportHandlers } from "./space/useSpaceViewportHandlers";
import { StableTerminalPane } from "./StableTerminalPane";
import { TiledTerminalFrame, type SpacePaneDrag } from "./TiledTerminalFrame";
import "./terminal-space-base.css";
import "./terminal-space-card.css";
import "./terminal-space-chrome.css";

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
  onMoveToGroup: (sessionId: string, groupId: string) => void;
  onSplit: (terminalId: string) => void;
  onToggleFocus: (terminalId: string) => void;
};

export function TerminalWorkspaceLayout({ layout, focusedTerminalId, terminals, visibleTerminalIds, restoringTerminals = false, workspaceId, onDockToTiledLayout, onModeState, activeTerminalId, onLinkHint, onNotice, onFocus, onExit, onClose, onMove, onResize, groups, activeGroupId, editingTerminalId, terminalNameDraft, nameInputRef, onBeginRename, onChangeRenameDraft, onSaveRename, onCancelRename, onMoveToGroup, onSplit, onToggleFocus }: TerminalWorkspaceLayoutProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const scrollportRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef(new Map<string, HTMLDivElement>());
  const paneDragRef = useRef<SpacePaneDrag | null>(null);
  const [draggingPaneId, setDraggingPaneId] = useState<string | null>(null);
  const [dropTargetPaneId, setDropTargetPaneId] = useState<string | null>(null);
  const space = useTerminalSpace({
    workspaceId,
    groups,
    terminals,
    activeGroupId,
    activeTerminalId,
    restoring: restoringTerminals,
    onDockToTiledLayout,
    onFocus,
  });
  const spaceActive = space.mode === "floating" && !focusedTerminalId;
  useEffect(() => {
    if (space.ready) onModeState(space.mode, space.setMode, workspaceId);
  }, [space.ready, space.mode, space.setMode, onModeState, workspaceId]);
  const viewportHandlers = useSpaceViewportHandlers(space, spaceActive, workspaceId);
  const focusTerminalInSpace = useCallback((sessionId: string) => {
    if (spaceActive) space.selectTerminal(sessionId);
    else onFocus(sessionId);
  }, [spaceActive, space.selectTerminal, onFocus]);

  const tiledAllTerminals = !focusedTerminalId && space.mode === "tiled" && Boolean(layout);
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
  }, [activeTerminalId, focusedTerminalId, space.mode, spaceActive, layout, tiledSurfaceWidth, visibleTerminalIds.join("\u0000")]);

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
  const openPaneMenu = (terminal: TerminalSession, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPaneMenu({
      x: event.clientX,
      y: event.clientY,
      label: `${terminal.name} actions`,
      items: terminalMenuItems(groups.filter((group) => group.id !== (spaceActive ? space.groupOf[terminal.id] : activeGroupId)), {
        onRename: () => onBeginRename(terminal),
        onMove: (groupId) => onMoveToGroup(terminal.id, groupId),
        onSplit: () => onSplit(terminal.id),
        onClose: () => onClose(terminal.id),
      }),
    });
  };

  const groupNames = useMemo(() => Object.fromEntries(groups.map((group) => [group.id, group.name])), [groups]);
  const spaceGroups = useMemo(() => {
    const assigned = new Set<string>();
    const list: Array<{ id: string; terminalIds: readonly string[] }> = [];
    for (const group of groups) {
      const ids = group.terminalIds.filter((id) => terminals.some((terminal) => terminal.id === id) && !assigned.has(id));
      if (ids.length === 0) continue;
      for (const id of ids) assigned.add(id);
      list.push({ id: group.id, terminalIds: ids });
    }
    const ungrouped = terminals.filter((terminal) => !assigned.has(terminal.id)).map((terminal) => terminal.id);
    if (ungrouped.length > 0) list.push({ id: "__ungrouped__", terminalIds: ungrouped });
    return list;
  }, [groups, terminals]);
  const waitingSet = useMemo(() => new Set(space.waitingIds), [space.waitingIds]);
  const sceneModel = useMemo(() => {
    if (!spaceActive) return buildSceneModel([], []);
    const cards = terminals.flatMap((terminal) => {
      const meta = space.cardMeta[terminal.id];
      if (!meta) return [];
      const state = spaceCardState(terminal, meta.kind);
      const groupId = space.groupOf[terminal.id];
      return [{
        id: terminal.id,
        name: terminal.name,
        tool: terminal.profileId ?? terminal.shellLabel ?? terminal.shell,
        path: terminal.workingDirectory ?? "",
        kind: meta.kind,
        state: waitingSet.has(terminal.id) && state !== "exited" ? "waiting" as const : state,
        parentId: terminal.parentId,
        groupId,
        groupName: groupNames[groupId] ?? "",
        tileSize: meta.tileSize,
        selected: terminal.id === space.selectedId,
        hidden: space.isFiltered(terminal.id),
        editing: terminal.id === editingTerminalId,
      }];
    });
    const shown = spaceGroups.filter((group) => space.filter === "all" || group.id === space.filter);
    return buildSceneModel(cards, shown.map((group) => ({ id: group.id, name: groupNames[group.id] ?? "Ungrouped", count: group.terminalIds.length })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceActive, terminals, space.cardMeta, space.selectedId, space.filter, waitingSet, groupNames, spaceGroups, editingTerminalId]);
  const terminalStates = useMemo(() => Object.fromEntries(sceneModel.cards.map((card) => [card.id, card.state])), [sceneModel]);
  const selectSpaceGroup = useCallback((groupId: string) => {
    space.setFilter(groupId);
    space.fitGroup(groupId);
  }, [space.setFilter, space.fitGroup]);

  return <div
    className={`terminal-layout-scrollport${tiledAllTerminals ? " is-tiled" : ""}${spaceActive ? " is-space" : ""}`}
    ref={(element) => { scrollportRef.current = element; space.viewportRef.current = element; }}
    tabIndex={spaceActive ? 0 : undefined}
    data-space-animation={spaceActive ? (space.animationOn ? "on" : "off") : undefined}
    onKeyDown={viewportHandlers.onKeyDown}
    onPointerDown={viewportHandlers.onPointerDown}
    onPointerMove={spaceActive ? space.movePan : undefined}
    onPointerUp={spaceActive ? space.endPan : undefined}
    onPointerCancel={spaceActive ? space.endPan : undefined}
  >
  {spaceActive && <SpaceScene
    frame={space.frame}
    model={sceneModel}
    requestFrame={space.requestFrame}
    onSelectGroup={selectSpaceGroup}
  />}
  <PointerMenu target={paneMenu} onClose={closePaneMenu} />
  <div
    className={`terminal-layout-surface ${space.mode === "floating" ? "floating-terminal-canvas" : ""}${spaceActive ? " space-world" : ""}${tiledAllTerminals ? " tiled-scroll-canvas" : ""}`}
    style={tiledAllTerminals ? { "--terminal-layout-min-width": `${minimumTiledWidth}px` } as CSSProperties : undefined}
    ref={(element) => { surfaceRef.current = element; }}
    data-mode={space.mode}
    data-pane-dragging={draggingPaneId || space.draggingSessionId ? "true" : undefined}
  >
    {terminals.map((terminal) => {
      const paneRect = geometry.panes.get(terminal.id);
      const meta = space.cardMeta[terminal.id];
      const waiting = waitingSet.has(terminal.id);
      const terminalPane = <Suspense key={terminal.id} fallback={<div className="terminal-placeholder">Loading terminal…</div>}>
        <TerminalPane
          sessionId={terminal.id}
          shell={terminal.shell}
          profileId={terminal.profileId}
          workingDirectory={terminal.workingDirectory}
          startCommand={terminal.startCommand}
          focusOnStart={terminal.focusOnStart}
          active={spaceActive ? terminal.id === space.selectedId : terminal.id === activeTerminalId}
          visible={spaceActive ? true : Boolean(paneRect)}
          detail={spaceActive ? space.detailFor(terminal.id) : undefined}
          interactive={spaceActive ? space.interactiveFor(terminal.id) : undefined}
          onLinkHint={onLinkHint}
          onNotice={onNotice}
          onFocus={focusTerminalInSpace}
          onExit={onExit}
        />
      </Suspense>;
      return <StableTerminalPane key={terminal.id} pane={terminalPane}>{(slot) => !spaceActive ? <TiledTerminalFrame
        key={terminal.id}
        terminal={terminal}
        mode={space.mode}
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
      >{slot}</TiledTerminalFrame> : <SpaceCardFrame
        key={terminal.id}
        id={terminal.id}
        frame={space.frame}
        terminal={terminal}
        selected={terminal.id === space.selectedId}
        attention={waiting}
        kind={meta?.kind}
        tileSize={meta?.tileSize}
        windowSize={space.windowSizes[terminal.id]}
        interactive={space.interactiveFor(terminal.id)}
        filtered={space.isFiltered(terminal.id)}
        editing={editingTerminalId === terminal.id}
        nameDraft={terminalNameDraft}
        nameInputRef={nameInputRef}
        onBeginRename={() => onBeginRename(terminal)}
        onChangeNameDraft={onChangeRenameDraft}
        onSaveRename={onSaveRename}
        onCancelRename={onCancelRename}
        callbacks={{
          onActivate: (id) => space.flyToTerminal(id),
          onFocus: () => onToggleFocus(terminal.id),
          onClose: (id) => onClose(id),
          onStartDrag: (id, event) => space.startDrag(id, event),
          onMoveDrag: (id, event) => space.moveDrag(id, event),
          onEndDrag: (id, event) => space.endDrag(id, event),
          onCancelDrag: (id, event) => space.cancelDrag(id, event),
          onStartResize: (id, direction, event) => space.startResize(id, direction, event),
          onMoveResize: (id, event) => space.moveResize(id, event),
          onEndResize: (id, event) => space.endResize(id, event),
          onCancelResize: (id, event) => space.cancelResize(id, event),
          onNudgeResize: (id, direction, key) => space.nudgeResize(id, direction, key),
          onOpenMenu: (_id, event) => openPaneMenu(terminal, event),
          onHoverChange: (id, hovered) => space.setHoveredSession(hovered ? id : null),
        }}
      >{slot}</SpaceCardFrame>}</StableTerminalPane>;
    })}
    {!spaceActive && geometry.dividers.map((divider) => <LayoutDivider key={divider.id} divider={divider} surfaceRef={surfaceRef} onResize={onResize} />)}
  </div>
  {spaceActive && <SpaceChrome space={space} groups={groups} terminals={terminals} />}
  {spaceActive && <SpaceFrameMinimap
    frame={space.frame}
    groups={spaceGroups}
    groupNames={groupNames}
    selectedId={space.selectedId}
    filter={space.filter}
    terminalStates={terminalStates}
    onCenter={space.centerOn}
  />}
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
