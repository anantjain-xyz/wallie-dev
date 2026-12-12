export function workspaceActionError(status: number, body: unknown): string | undefined {
  const error = body && typeof body === "object" && "error" in body ? body.error : null;
  if (status === 401 && error === "Sign in before managing workspace settings.") {
    return "Sign in to Wallie, then try this action again.";
  }
  if (status === 403 && error === "Workspace admin access is required for this action.") {
    return "Only workspace owners and admins can do this.";
  }
  if (status === 403 && error === "Only the workspace owner can perform this action.") {
    return error;
  }
  if (status === 404 && error === "Workspace not found.") {
    return "This workspace isn’t available to your account.";
  }
  if (status === 409 && error === "Workspace deletion is in progress.") {
    return error;
  }
  return undefined;
}

/** The notice for a workspace action refused because of the viewer's sign-in or access. */
export function workspaceAccessNotice(status: number) {
  if (status === 401) return "Sign in to Wallie, then try this action again.";
  if (status === 404) return "This workspace isn’t available to your account.";
  return null;
}
