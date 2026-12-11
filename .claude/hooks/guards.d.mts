// Types for guards.mjs, so src/lib/verification/agent-hooks.test.ts typechecks.
export function protectedEditReason(
  relativePath: string,
  isBaseMigration: (path: string) => boolean,
): string | null;
export function deniedBashReason(command: string): string | null;
export const FORMATTABLE: RegExp;
export const LINTABLE: RegExp;
