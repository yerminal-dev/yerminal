import type { TerminalGroup } from "../terminalWorkspaceActions";
import type { TerminalSession } from "../terminalTypes";
import { FloatingTerminalDockGuides } from "../FloatingTerminalLayoutControls";
import { SpaceBackdrop } from "./SpaceBackdrop";
import { SpaceEdgeMarkers } from "./SpaceEdgeMarkers";
import { SpaceToolbar } from "./SpaceToolbar";
import type { TerminalSpaceController } from "./spaceController";

type Props = {
  space: TerminalSpaceController;
  groups: TerminalGroup[];
  terminals: TerminalSession[];
};

export function SpaceChrome({ space, groups, terminals }: Props) {
  const terminalNames = Object.fromEntries(terminals.map((terminal) => [terminal.id, terminal.name]));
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
      motion={space.motion}
      onMotion={space.setMotion}
      reducedMotion={space.reducedMotion}
      nearCount={space.nearCount}
      waitingCount={space.waitingIds.length}
      onFitAll={space.fitAll}
      onFitGroup={() => space.fitGroup()}
      onZoom100={space.zoom100}
      onZoomIn={() => space.zoomBy(1.25)}
      onZoomOut={() => space.zoomBy(1 / 1.25)}
      onNextWaiting={space.nextWaiting}
      onHeightChange={space.setToolbarHeight}
    />
    <SpaceEdgeMarkers
      frame={space.frame}
      waitingIds={space.waitingIds}
      isFiltered={space.isFiltered}
      terminalNames={terminalNames}
      onFlyTo={space.flyToTerminal}
    />
    <FloatingTerminalDockGuides activeEdge={space.dockTarget} />
  </>;
}
