type SpaceNavigationHandler = {
  workspaceId: string;
  flyToTerminal: (sessionId: string) => void;
  fitGroup: (groupId?: string) => void;
};

let navigation: SpaceNavigationHandler | null = null;

export function setSpaceNavigation(handler: SpaceNavigationHandler | null): void {
  navigation = handler;
}

export function spaceNavigationFor(workspaceId: string): SpaceNavigationHandler | null {
  return navigation && navigation.workspaceId === workspaceId ? navigation : null;
}

export function navigateSpaceToTerminal(workspaceId: string, sessionId: string): boolean {
  const handler = spaceNavigationFor(workspaceId);
  if (!handler) return false;
  handler.flyToTerminal(sessionId);
  return true;
}

export function navigateSpaceToGroup(workspaceId: string, groupId: string): boolean {
  const handler = spaceNavigationFor(workspaceId);
  if (!handler) return false;
  handler.fitGroup(groupId);
  return true;
}
