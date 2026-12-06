type WorkspaceNavigationGuard = (navigate: () => void, trigger: HTMLElement | null) => void;

const activeGuards: WorkspaceNavigationGuard[] = [];

export function registerWorkspaceNavigationGuard(guard: WorkspaceNavigationGuard) {
  activeGuards.push(guard);
  return () => {
    const index = activeGuards.lastIndexOf(guard);
    if (index >= 0) activeGuards.splice(index, 1);
  };
}

export function runWorkspaceGuardedNavigation(
  navigate: () => void,
  trigger: HTMLElement | null = null,
) {
  const guard = activeGuards.at(-1);
  if (guard) {
    guard(navigate, trigger);
    return;
  }
  navigate();
}
