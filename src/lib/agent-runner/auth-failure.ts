/**
 * Whether a CLI's stderr, or its own error for a failed turn, reports a rejected sign-in or API key.
 *
 * A match can disable a saved credential, so each term needs word boundaries:
 * an id such as `8f2401ac` is not a 401. Pass the whole output, not the excerpt
 * shown to people, because warnings can come before the failure.
 */
export function isAuthFailure(stderr: string): boolean {
  return (
    /\b401\b/.test(stderr) ||
    /\bunauthori[sz]ed\b/i.test(stderr) ||
    /\bnot authenticated\b/i.test(stderr) ||
    /\bauth(?:entication)? (?:failed|required|error)\b/i.test(stderr) ||
    /\binvalid (?:credential|credentials|grant|api key)\b/i.test(stderr) ||
    /\bexpired api key\b/i.test(stderr) ||
    /\b(?:access|refresh) token (?:expired|invalid|revoked)\b/i.test(stderr)
  );
}
