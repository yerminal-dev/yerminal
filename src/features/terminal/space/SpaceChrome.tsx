import type { TerminalGroup } from "../terminalWorkspaceActions";
import { FloatingTerminalDockGuides } from "../FloatingTerminalLayoutControls";
import { SpaceBackdrop } from "./SpaceBackdrop";
import { SpaceEdgeMarkers } from "./SpaceOverlay";
import { SpaceMinimap } from "./SpaceMinimap";
import { SpaceToolbar } from "./SpaceToolbar";
import type { TerminalSpaceController } from "./spaceController";

type Props = {
  space: TerminalSpaceController;
  groups: TerminalGroup[];
  groupNames: Record<string, string>;
  terminalNames: Record<string, string>;
  terminalState: (id: string) => string;
};

export function SpaceChrome({ space, groups, groupNames, terminalNames, terminalState }: Props) {
  return <>
    <SpaceBackdrop camera={space.camera} viewport={space.viewport} animationOn={space.animationOn} subscribeFrame={space.subscribeFrame} />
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
      camera={space.camera}
      viewport={space.viewport}
      rects={space.rects}
      groups={space.groups}
      groupNames={groupNames}
      worldBounds={space.worldBounds}
      waitingIds={space.waitingIds}
      selectedId={space.selectedId}
      terminalState={terminalState}
      onCenter={space.centerOn}
    />
    <SpaceEdgeMarkers
      waitingIds={space.waitingIds}
      rects={space.rects}
      camera={space.camera}
      viewport={space.viewport}
      isFiltered={space.isFiltered}
      terminalNames={terminalNames}
      onFlyTo={space.flyToTerminal}
    />
    <FloatingTerminalDockGuides activeEdge={space.dockTarget} />
  </>;
}
