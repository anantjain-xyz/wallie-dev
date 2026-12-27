/** The first non-blank string among a user's metadata `keys`, trimmed. */
export function getUserMetadataString(
  user: { user_metadata?: Record<string, unknown> },
  keys: string[],
) {
  for (const key of keys) {
    const value = user.user_metadata?.[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  return undefined;
}
