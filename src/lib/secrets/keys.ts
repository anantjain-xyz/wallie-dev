export const LINEAR_API_KEY_NAME = "LINEAR_API_KEY";

export function normalizeWorkspaceSecretKey(key: string) {
  return key.trim().toUpperCase();
}
