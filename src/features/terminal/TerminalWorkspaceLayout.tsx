import { displayPath } from "./displayPath";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { PointerMenu, type PointerMenuTarget } from "../workspace/PointerMenu";
import type { TerminalExitOptions } from "./TerminalPane";
import { PaneRenameInput } from "./TerminalPaneMenu";
import { TerminalAttentionBadge } from "./TerminalAttentionBadge";
import type { TerminalGroup } from "./terminalWorkspaceActions";
import type { LayoutNode, TerminalSession } from "./terminalTypes";
import { getLayoutGeometry, getMinimumTerminalLayoutWidth, terminalMenuItems, type LayoutDividerInfo, type LayoutRect } from "./terminalLayoutTree";
import { SpaceLinksLayer } from "./space/SpaceOverlay";
import { SpaceSummary, SpaceStateChip, terminalStateKind } from "./space/SpaceSummary";
import { midLineCount } from "./space/spaceDetail";
import { SpaceChrome } from "./space/SpaceChrome";
import { useTerminalSpace } from "./space/useTerminalSpace";
import { useSpaceViewportHandlers } from "./space/useSpaceViewportHandlers";
import { RESIZE_DIRECTIONS, type SpaceResizeDirection } from "./space/spaceInteraction";
import "./space/../terminal-space.css";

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

export function TerminalWorkspaceLayout({ layout, focusedTerminalId, terminals, visibleTerminalIds, restoringTerminals = false, workspaceId, onDockToTiledLayout, onModeState, activeTerminalId, onLinkHint, onFocus, onExit, onClose, onMove, onResize, groups, activeGroupId, editingTerminalId, terminalNameDraft, nameInputRef, onBeginRename, onChangeRenameDraft, onSaveRename, onCancelRename, onMoveToGroup, onSplit, onToggleFocus }: TerminalWorkspaceLayoutProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const scrollportRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef(new Map<string, HTMLDivElement>());
  const paneDragRef = useRef<{ sourceId: string; pointerId: number; startX: number; startY: number; started: boolean } | null>(null);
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
  useEffect(() => {
    if (!spaceActive) return;
    const world = surfaceRef.current;
    if (!world) return;
    const apply = (camera: { x: number; y: number; z: number }) => {
      world.style.transform = `translate(${(-camera.x * camera.z).toFixed(2)}px, ${(-camera.y * camera.z).toFixed(2)}px) scale(${camera.z.toFixed(6)})`;
      world.style.setProperty("--inv", (1 / camera.z).toFixed(6));
      world.style.setProperty("--space-z", camera.z.toFixed(6));
    };
    apply(space.getCamera());
    const unsubscribe = space.subscribeCamera(apply);
    return () => {
      unsubscribe();
      world.style.transform = "";
      world.style.removeProperty("--inv");
      world.style.removeProperty("--space-z");
    };
  }, [spaceActive, space.getCamera, space.subscribeCamera]);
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

  return <div
    className={`terminal-layout-scrollport${tiledAllTerminals ? " is-tiled" : ""}${spaceActive ? " is-space" : ""}`}
    ref={(element) => { scrollportRef.current = element; space.viewportRef.current = element; }}
    tabIndex={spaceActive ? 0 : undefined}
    data-panning={space.panning ? "true" : undefined}
    data-space-animation={spaceActive ? (space.animationOn ? "on" : "off") : undefined}
    onKeyDown={viewportHandlers.onKeyDown}
    onPointerDown={viewportHandlers.onPointerDown}
    onPointerMove={spaceActive ? space.movePan : undefined}
    onPointerUp={spaceActive ? space.endPan : undefined}
    onPointerCancel={spaceActive ? space.endPan : undefined}
  >
  <PointerMenu target={paneMenu} onClose={closePaneMenu} />
  <div
    className={`terminal-layout-surface ${space.mode === "floating" ? "floating-terminal-canvas" : ""}${spaceActive ? " space-world" : ""}${tiledAllTerminals ? " tiled-scroll-canvas" : ""}`}
    style={tiledAllTerminals ? { "--terminal-layout-min-width": `${minimumTiledWidth}px` } as CSSProperties : undefined}
    ref={(element) => { surfaceRef.current = element; }}
    data-mode={space.mode}
    data-pane-dragging={draggingPaneId || space.draggingSessionId ? "true" : undefined}
  >
    {spaceActive && <SpaceLinksLayer
      links={space.links}
      rects={space.rects}
      groupOf={space.groupOf}
      groupBounds={space.groupBounds}
      groups={space.groups}
      worldBounds={space.worldBounds}
      layout={space.layout}
      filter={space.filter}
      isFiltered={space.isFiltered}
      groupNames={groupNames}
      onSelectGroup={(groupId) => { space.setFilter(groupId); space.fitGroup(groupId); }}
    />}
    {terminals.map((terminal) => {
      const spaceRect = spaceActive ? space.rects[terminal.id] : undefined;
      const rect = spaceActive ? spaceRect : geometry.panes.get(terminal.id);
      const isFloating = spaceActive || (!focusedTerminalId && space.mode === "floating" && visibleTerminalIds.includes(terminal.id));
      const isSingleTerminal = focusedTerminalId === terminal.id || (!layout && space.mode === "tiled" && visibleTerminalIds.length === 1 && visibleTerminalIds[0] === terminal.id);
      const hasPaneHeader = spaceActive ? true : Boolean(rect && (isFloating || space.mode === "tiled"));
      const detailLevel = spaceActive ? space.detailFor(terminal.id) : undefined;
      const filtered = spaceActive ? space.isFiltered(terminal.id) : false;
      const interactive = spaceActive ? space.interactiveFor(terminal.id) : undefined;
      const statusKind = spaceActive ? terminalStateKind(terminal) : undefined;
      const style: CSSProperties = rect
        ? spaceActive && spaceRect
          ? { left: `${spaceRect.x}px`, top: `${spaceRect.y}px`, width: `${spaceRect.width}px`, height: `${spaceRect.height}px` }
          : { left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%` }
        : { display: "none" };
      const startDragOrReorder = (event: React.PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button, .space-resize-handle")) return;
        if (spaceActive) { space.startDrag(terminal.id, event); return; }
        if (!layout || focusedTerminalId) return;
        if (isFloating) return;
        event.preventDefault();
        onFocus(terminal.id);
        paneDragRef.current = { sourceId: terminal.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      };
      const movePaneOrSpace = (event: React.PointerEvent<HTMLElement>) => {
        if (spaceActive) { space.moveDrag(terminal.id, event); return; }
        const drag = paneDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.started && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
        drag.started = true;
        setDraggingPaneId(drag.sourceId);
        setDropTargetPaneId(findPaneAtPoint(event.clientX, event.clientY, drag.sourceId));
      };
      const endPaneOrSpace = (event: React.PointerEvent<HTMLElement>) => {
        if (spaceActive) { space.endDrag(terminal.id, event); return; }
        finishPaneDrag(event);
      };
      const cancelPaneOrSpace = (event: React.PointerEvent<HTMLElement>) => {
        if (spaceActive) { space.cancelDrag(terminal.id, event); return; }
        if (paneDragRef.current?.pointerId !== event.pointerId) return;
        paneDragRef.current = null;
        setDraggingPaneId(null);
        setDropTargetPaneId(null);
      };
      return <div
        key={terminal.id}
        className={`terminal-pane-frame ${rect && !spaceActive && layout ? "layout-pane" : ""} ${isSingleTerminal ? "single-terminal-pane" : ""} ${isFloating ? "floating-terminal-window" : ""}${spaceActive ? " space-window" : ""} ${!isFloating && space.mode === "tiled" ? "tiled-pane" : ""}`}
        style={style}
        ref={(element) => {
          if (element) paneRefs.current.set(terminal.id, element);
          else paneRefs.current.delete(terminal.id);
        }}
        data-terminal-id={terminal.id}
        data-space-terminal-id={spaceActive ? terminal.id : undefined}
        data-active={spaceActive ? (terminal.id === space.selectedId ? "true" : undefined) : terminal.id === activeTerminalId ? "true" : undefined}
        data-selected={spaceActive && terminal.id === space.selectedId ? "true" : undefined}
        data-detail={detailLevel}
        data-filtered={filtered ? "true" : undefined}
        data-interactive={spaceActive ? String(Boolean(interactive)) : undefined}
        data-status={statusKind}
        data-waiting={spaceActive && space.waitingIds.includes(terminal.id) ? "true" : undefined}
        data-dragging={space.draggingSessionId === terminal.id ? "true" : undefined}
        data-resizing={space.resizingSessionId === terminal.id ? "true" : undefined}
        data-drag-over={dropTargetPaneId === terminal.id ? "true" : undefined}
        data-drag-source={draggingPaneId === terminal.id ? "true" : undefined}
        onContextMenu={(event) => openPaneMenu(terminal, event)}
      >
        {spaceActive && RESIZE_DIRECTIONS.map((direction: SpaceResizeDirection) => <div
          key={direction}
          className={`floating-terminal-resize-handle space-resize-handle ${direction.includes("-") ? "corner" : "edge"} ${direction}`}
          role="separator"
          tabIndex={0}
          aria-orientation={direction === "left" || direction === "right" ? "vertical" : direction === "top" || direction === "bottom" ? "horizontal" : undefined}
          aria-label={`Resize ${terminal.name} ${direction}`}
          aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
          title="Drag to resize · Alt+Shift+Arrow to adjust while focused"
          onFocus={() => focusTerminalInSpace(terminal.id)}
          onKeyDown={(event) => {
            if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
            if (space.nudgeResize(terminal.id, direction, event.key)) {
              event.preventDefault();
              event.stopPropagation();
              onFocus(terminal.id);
            }
          }}
          onPointerDown={(event) => space.startResize(terminal.id, direction, event)}
          onPointerMove={(event) => space.moveResize(terminal.id, event)}
          onPointerUp={(event) => space.endResize(terminal.id, event)}
          onPointerCancel={(event) => space.cancelResize(terminal.id, event)}
        />)}
        <div className="pane-box" data-focused={focusedTerminalId === terminal.id ? "true" : undefined}>
        {hasPaneHeader && <header
          className={`terminal-pane-header ${isSingleTerminal ? "single-terminal-pane-header" : ""}`}
          onPointerDown={startDragOrReorder}
          onPointerMove={movePaneOrSpace}
          onPointerUp={endPaneOrSpace}
          onPointerCancel={cancelPaneOrSpace}
          onMouseDown={(event) => {
            if (!isFloating || (spaceActive ? terminals.length : visibleTerminalIds.length) <= 1 || event.button !== 1) return;
            if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
            event.preventDefault();
          }}
          onAuxClick={(event) => {
            if (!isFloating || (spaceActive ? terminals.length : visibleTerminalIds.length) <= 1 || event.button !== 1) return;
            if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
            event.preventDefault();
            event.stopPropagation();
            onClose(terminal.id);
          }}
        >
          <span className={`pane-dot${terminal.exited ? "" : " on"}`} aria-hidden="true" />
          {editingTerminalId === terminal.id ? <PaneRenameInput terminalName={terminal.name} value={terminalNameDraft} inputRef={nameInputRef} onChange={onChangeRenameDraft} onSave={onSaveRename} onCancel={onCancelRename} />
            : <span className="terminal-pane-title" title={terminal.name} onDoubleClick={() => onBeginRename(terminal)}>{terminal.name}</span>}
          {terminal.workingDirectory && <span className="pane-cwd" title={displayPath(terminal.workingDirectory) ?? undefined}>{displayPath(terminal.workingDirectory)}</span>}
          <span className="pane-spacer" />
          {spaceActive && <SpaceStateChip terminal={terminal} />}
          <TerminalAttentionBadge sessionId={terminal.id} />
          {focusedTerminalId === terminal.id && <span className="pane-focus-badge" title="Only this terminal is shown. Press Esc to show all.">Focused</span>}
          {(focusedTerminalId === terminal.id || (spaceActive ? terminals.length : visibleTerminalIds.length) > 1) && <button className="pane-icon-button pane-show-all" type="button" aria-label={focusedTerminalId === terminal.id ? "Show all terminals" : "Focus " + terminal.name} aria-pressed={focusedTerminalId === terminal.id} data-active={focusedTerminalId === terminal.id ? "true" : undefined} title={focusedTerminalId === terminal.id ? "Focus mode on: show all terminals (Esc)" : "Focus mode: show only this terminal"} onClick={() => onToggleFocus(terminal.id)}>{focusedTerminalId === terminal.id ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}</button>}
          <button className="pane-icon-button pane-close" type="button" aria-label={"Close " + terminal.name} title="Close terminal" onClick={() => onClose(terminal.id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
        </header>}
        <div
          className="terminal-pane-body"
          onPointerDown={(event) => {
            if (!spaceActive || interactive || event.button !== 0) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(".space-far-head")) return;
            event.preventDefault();
            event.stopPropagation();
            space.flyToTerminal(terminal.id);
          }}
        >
          <Suspense key={terminal.id} fallback={<div className="terminal-placeholder">Loading terminal…</div>}>
            <TerminalPane
              sessionId={terminal.id}
              shell={terminal.shell}
              profileId={terminal.profileId}
              workingDirectory={terminal.workingDirectory}
              startCommand={terminal.startCommand}
              focusOnStart={terminal.focusOnStart}
              active={spaceActive ? terminal.id === space.selectedId : terminal.id === activeTerminalId}
              visible={spaceActive ? true : Boolean(rect)}
              detail={detailLevel}
              interactive={interactive}
              onLinkHint={onLinkHint}
              onFocus={focusTerminalInSpace}
              onExit={onExit}
            />
          </Suspense>
        </div>
        {spaceActive && detailLevel && detailLevel !== "near" && <SpaceSummary
          sessionId={terminal.id}
          terminal={terminal}
          detail={detailLevel}
          tier={space.detail.farTiers[terminal.id] ?? 0}
          midLines={midLineCount((spaceRect?.height ?? 0) * space.camera.z)}
          waiting={space.waitingIds.includes(terminal.id)}
          onBodyPointerDown={(event) => {
            if (event.button !== 0) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(".space-far-head, .space-mid-head, button, input")) return;
            event.preventDefault();
            event.stopPropagation();
            space.flyToTerminal(terminal.id);
          }}
          onDragPointerDown={(event) => {
            if (event.button !== 0) return;
            if (event.target instanceof Element && event.target.closest("button, input")) return;
            space.startDrag(terminal.id, event);
          }}
          onDragPointerMove={(event) => space.moveDrag(terminal.id, event)}
          onDragPointerUp={(event) => space.endDrag(terminal.id, event)}
          onDragPointerCancel={(event) => space.cancelDrag(terminal.id, event)}
        />}
        </div>
      </div>;
    })}
    {!spaceActive && geometry.dividers.map((divider) => <LayoutDivider key={divider.id} divider={divider} surfaceRef={surfaceRef} onResize={onResize} />)}
  </div>
  {spaceActive && <SpaceChrome space={space} groups={groups} terminals={terminals} groupNames={groupNames} />}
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
