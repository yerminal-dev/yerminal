import type { TerminalGroup } from "../terminalWorkspaceActions";
import type { TerminalSession } from "../terminalTypes";
import { FloatingTerminalDockGuides } from "../FloatingTerminalLayoutControls";
import { SpaceBackdrop } from "./SpaceBackdrop";
import { SpaceEdgeMarkers } from "./SpaceOverlay";
import { SpaceMinimap } from "./SpaceMinimap";
import { terminalStateKind } from "./SpaceSummary";
import { SpaceToolbar } from "./SpaceToolbar";
import type { TerminalSpaceController } from "./spaceController";

type Props = {
  space: TerminalSpaceController;
  groups: TerminalGroup[];
  terminals: TerminalSession[];
  groupNames: Record<string, string>;
};

export function SpaceChrome({ space, groups, terminals, groupNames }: Props) {
  const terminalNames = Object.fromEntries(terminals.map((terminal) => [terminal.id, terminal.name]));
  const terminalState = (id: string) => {
    const terminal = terminals.find((item) => item.id === id);
    return terminal ? terminalStateKind(terminal) : "shell";
  };
  return <>
    <SpaceBackdrop cameraRef={space.cameraRef} viewport={space.viewport} animationOn={space.animationOn} subscribeFrame={space.subscribeFrame} />
    <SpaceToolbar
      layout={space.layout}
      onLayout={space.setLayout}
      filter={space.filter}
      onFilter={(value) => {
        space.setFilter(value);
        if (value === "all") space.fitAll();
        else space.fitGroup(value);
      }}
      groups={groups.map((group) => ({ id: group.id, name: group.name }))}
      animationOn={space.animationOn}
      reducedMotion={space.reducedMotion}
      onToggleAnimation={space.toggleAnimation}
      nearCount={space.nearCount}
      waitingCount={space.waitingIds.length}
      onFitAll={space.fitAll}
      onFitGroup={() => space.fitGroup()}
      onZoom100={space.zoom100}
      onZoomIn={() => space.zoomBy(1.25)}
      onZoomOut={() => space.zoomBy(1 / 1.25)}
      onNextWaiting={space.nextWaiting}
    />
    <SpaceMinimap
      cameraRef={space.cameraRef}
      subscribeCamera={space.subscribeCamera}
      viewport={space.viewport}
      rects={space.rects}
      groups={space.groups}
      groupNames={groupNames}
      worldBounds={space.worldBounds}
      waitingIds={space.waitingIds}
      selectedId={space.selectedId}
      filter={space.filter}
      layout={space.layout}
      terminalState={terminalState}
      onCenter={space.centerOn}
    />
    <SpaceEdgeMarkers
      waitingIds={space.waitingIds}
      rects={space.rects}
      cameraRef={space.cameraRef}
      subscribeCamera={space.subscribeCamera}
      viewport={space.viewport}
      isFiltered={space.isFiltered}
      terminalNames={terminalNames}
      onFlyTo={space.flyToTerminal}
    />
    <FloatingTerminalDockGuides activeEdge={space.dockTarget} />
  </>;
}
