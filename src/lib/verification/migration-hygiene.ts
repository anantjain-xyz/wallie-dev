// Pure rules behind `pnpm check:migrations` and `pnpm db:migration:new`.
// scripts/check-migrations.ts and scripts/new-migration.ts own the file system
// and git access; everything here is deterministic and unit-tested.
import { createHash } from "node:crypto";

export const migrationsDirectory = "supabase/migrations";

export const migrationFilePattern = /^(\d{14})_[a-z0-9_]+\.sql$/;

/** Generator names: lowercase snake_case starting with a letter. */
export const migrationNamePattern = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/**
 * Non-migration entries allowed in supabase/migrations. Supabase applies every
 * file there, so keep this empty unless a file is deliberately not a migration.
 */
export const allowedNonMigrationFiles: ReadonlySet<string> = new Set<string>();

export type MigrationFile = Readonly<{
  /** File name inside supabase/migrations. */
  name: string;
  /** Git blob id of the file bytes (see gitBlobId). */
  blobId: string;
}>;

export type MigrationDiagnosticCode =
  | "invalid-name"
  | "invalid-version"
  | "unexpected-entry"
  | "duplicate-version"
  | "modified"
  | "deleted"
  | "out-of-order"
  | "lint"
  | "unexplained-lint-ignore";

export type MigrationDiagnostic = Readonly<{
  code: MigrationDiagnosticCode;
  file: string;
  message: string;
}>;

/**
 * Base ref for the immutability and ordering rules: MIGRATIONS_BASE_REF, else
 * the pull request's base branch on GitHub Actions, else origin/main.
 */
export function resolveMigrationsBaseRef(env: Readonly<Record<string, string | undefined>>) {
  if (env.MIGRATIONS_BASE_REF) return env.MIGRATIONS_BASE_REF;
  if (env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
  return "origin/main";
}

/** Parse a 14-digit YYYYMMDDHHMMSS version as a UTC instant, or null if invalid. */
export function parseMigrationVersion(version: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(version);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
    ? date
    : null;
}

export function formatMigrationVersion(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return (
    pad(date.getUTCFullYear(), 4) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds())
  );
}

export function migrationVersion(name: string): string | null {
  return migrationFilePattern.exec(name)?.[1] ?? null;
}

const minuteMs = 60_000;

/**
 * Version for a new migration: max(now, latest existing + 1 minute), truncated
 * to the minute (seconds 00). Several migrations on main are dated in the
 * future, so "now" alone would sort a new migration before applied ones.
 */
export function nextMigrationVersion(now: Date, existingVersions: Iterable<string>): string {
  let next = Math.floor(now.getTime() / minuteMs) * minuteMs;
  for (const version of existingVersions) {
    const date = parseMigrationVersion(version);
    if (!date) continue;
    next = Math.max(next, Math.floor(date.getTime() / minuteMs) * minuteMs + minuteMs);
  }
  return formatMigrationVersion(new Date(next));
}

/** Git's blob object id for the given bytes (sha1, or sha256 for sha256 repos). */
export function gitBlobId(bytes: Uint8Array, algorithm: "sha1" | "sha256" = "sha1"): string {
  return createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

/** Rules 1-2: file naming, valid UTC versions, and unique versions. */
export function checkMigrationNames(entries: readonly string[]): MigrationDiagnostic[] {
  const diagnostics: MigrationDiagnostic[] = [];
  const filesByVersion = new Map<string, string[]>();

  for (const name of [...entries].sort()) {
    if (allowedNonMigrationFiles.has(name)) continue;
    if (!name.endsWith(".sql")) {
      diagnostics.push({
        code: "unexpected-entry",
        file: name,
        message: `${name} is not a migration. Only YYYYMMDDHHMMSS_snake_name.sql files belong in ${migrationsDirectory}; move it elsewhere or add it to allowedNonMigrationFiles.`,
      });
      continue;
    }
    const version = migrationVersion(name);
    if (version === null) {
      diagnostics.push({
        code: "invalid-name",
        file: name,
        message: `${name} does not match YYYYMMDDHHMMSS_snake_name.sql (lowercase letters, digits, underscores). Create migrations with \`pnpm db:migration:new <name>\`.`,
      });
      continue;
    }
    if (parseMigrationVersion(version) === null) {
      diagnostics.push({
        code: "invalid-version",
        file: name,
        message: `${name} has version ${version}, which is not a valid UTC date-time (YYYYMMDDHHMMSS).`,
      });
      continue;
    }
    filesByVersion.set(version, [...(filesByVersion.get(version) ?? []), name]);
  }

  for (const [version, names] of filesByVersion) {
    if (names.length < 2) continue;
    for (const name of names) {
      diagnostics.push({
        code: "duplicate-version",
        file: name,
        message: `${name} shares version ${version} with ${names.filter((other) => other !== name).join(", ")}. Migration versions must be unique; regenerate the newer file with \`pnpm db:migration:new <name>\`.`,
      });
    }
  }

  return diagnostics;
}

/**
 * A reviewed squash of the migration chain into its baseline, recorded in
 * supabase/migration-squash.json. It permits exactly two departures from the
 * immutability rule: deleting base migrations up to `squashedThrough`, and
 * replacing the baseline with the file whose git blob id is `baselineBlobId`.
 * Once the squash is on the base branch, neither applies.
 */
export type MigrationSquash = Readonly<{
  baseline: string;
  baselineBlobId: string;
  squashedThrough: string;
  sourceCommit: string;
}>;

export const migrationSquashManifestPath = "supabase/migration-squash.json";

/** Parse supabase/migration-squash.json, or throw with what is wrong. */
export function parseMigrationSquash(text: string): MigrationSquash {
  const value: unknown = JSON.parse(text);
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const field = (key: keyof MigrationSquash) => {
    const entry = record[key];
    if (typeof entry !== "string" || entry === "") {
      throw new Error(`${migrationSquashManifestPath}: ${key} must be a non-empty string.`);
    }
    return entry;
  };
  const squash = {
    baseline: field("baseline"),
    baselineBlobId: field("baselineBlobId"),
    squashedThrough: field("squashedThrough"),
    sourceCommit: field("sourceCommit"),
  };
  if (migrationVersion(squash.baseline) === null) {
    throw new Error(`${migrationSquashManifestPath}: baseline must be a migration file name.`);
  }
  if (parseMigrationVersion(squash.squashedThrough) === null) {
    throw new Error(`${migrationSquashManifestPath}: squashedThrough must be a migration version.`);
  }
  return squash;
}

/**
 * Rules 3-4 against the merge-base: base migrations are immutable (not edited,
 * deleted, or renamed), and added migrations sort after every base migration.
 * A squash manifest (see MigrationSquash) allows the squash itself.
 */
export function checkMigrationsAgainstBase(
  base: readonly MigrationFile[],
  current: readonly MigrationFile[],
  manifest: MigrationSquash | null = null,
): MigrationDiagnostic[] {
  const diagnostics: MigrationDiagnostic[] = [];
  // The manifest describes one squash. Once its baseline is on the base
  // branch, that squash has landed, and later deletions are checked as usual.
  const squash =
    manifest !== null &&
    base.find((file) => file.name === manifest.baseline)?.blobId !== manifest.baselineBlobId
      ? manifest
      : null;
  const currentByName = new Map(current.map((file) => [file.name, file]));
  const baseNames = new Set<string>();
  let baseMaxVersion: string | null = null;

  for (const file of base) {
    baseNames.add(file.name);
    const version = migrationVersion(file.name);
    if (version !== null && (baseMaxVersion === null || version > baseMaxVersion)) {
      baseMaxVersion = version;
    }
    const currentFile = currentByName.get(file.name);
    const squashed =
      squash !== null &&
      file.name !== squash.baseline &&
      version !== null &&
      version <= squash.squashedThrough;
    if (!currentFile && squashed) {
      continue;
    }
    if (squash && file.name === squash.baseline && currentFile?.blobId === squash.baselineBlobId) {
      continue;
    }
    if (!currentFile) {
      diagnostics.push({
        code: "deleted",
        file: file.name,
        message: `${file.name} exists on the base branch but was deleted or renamed. Migrations are forward-only: restore it and add a new migration instead.`,
      });
    } else if (currentFile.blobId !== file.blobId) {
      diagnostics.push({
        code: "modified",
        file: file.name,
        message: `${file.name} differs from the base branch. Applied migrations are immutable: restore it (\`git checkout <base> -- ${migrationsDirectory}/${file.name}\`) and put the change in a new migration.`,
      });
    }
  }

  for (const file of current) {
    if (baseNames.has(file.name)) continue;
    const version = migrationVersion(file.name);
    if (version === null || baseMaxVersion === null || version > baseMaxVersion) continue;
    diagnostics.push({
      code: "out-of-order",
      file: file.name,
      message: `${file.name} is new on this branch but its version ${version} is not after the latest base migration (${baseMaxVersion}). Rename it with a later version, e.g. by regenerating it with \`pnpm db:migration:new <name>\`.`,
    });
  }

  return diagnostics.sort((left, right) => (left.file < right.file ? -1 : 1));
}

/** One finding from `squawk --reporter json`. */
type SquawkFinding = Readonly<{
  file: string;
  line: number;
  message: string;
  rule_name: string;
  help?: string | null;
}>;

function isSquawkFinding(value: unknown): value is SquawkFinding {
  if (typeof value !== "object" || value === null) return false;
  const finding = value as Record<string, unknown>;
  return (
    typeof finding.file === "string" &&
    typeof finding.line === "number" &&
    typeof finding.message === "string" &&
    typeof finding.rule_name === "string"
  );
}

/**
 * Rule 5: squawk findings on migrations added on this branch. Throws when the
 * report is not squawk's JSON, so a broken linter never reads as a pass.
 */
export function squawkDiagnostics(report: string): MigrationDiagnostic[] {
  const parsed: unknown = JSON.parse(report.trim() === "" ? "[]" : report);
  if (!Array.isArray(parsed) || !parsed.every(isSquawkFinding)) {
    throw new Error("squawk did not return its JSON report.");
  }
  return parsed.map((finding) => {
    const file = finding.file.split("/").pop() ?? finding.file;
    const line = finding.line + 1;
    const help = finding.help ? ` ${finding.help}.` : "";
    return {
      code: "lint",
      file,
      message: `${file}:${line} [${finding.rule_name}] ${finding.message}.${help} See https://squawkhq.com/docs/${finding.rule_name}. If the statement is safe here, put \`-- squawk-ignore ${finding.rule_name}\` on the line before it, directly under a comment that says why.`,
    };
  });
}

const squawkIgnorePattern = /^\s*(?:--|\/\*)\s*squawk-ignore(?:-file)?\b/;
const sqlCommentPattern = /^\s*--\s*(.*)$/;

/**
 * Rule 6: every `squawk-ignore` directive sits under a comment that explains
 * it (other directives in between share that comment).
 */
export function checkLintIgnoreReasons(file: string, sql: string): MigrationDiagnostic[] {
  const lines = sql.split(/\r?\n/);
  const diagnostics: MigrationDiagnostic[] = [];
  lines.forEach((line, index) => {
    if (!squawkIgnorePattern.test(line)) return;
    let previous = index - 1;
    while (previous >= 0 && squawkIgnorePattern.test(lines[previous])) previous -= 1;
    const reason = previous >= 0 ? sqlCommentPattern.exec(lines[previous])?.[1].trim() : undefined;
    if (reason && /[a-z]{3}/i.test(reason)) return;
    diagnostics.push({
      code: "unexplained-lint-ignore",
      file,
      message: `${file}:${index + 1} has a squawk-ignore directive with no reason. Put a \`--\` comment on the line above it that says why the statement is safe.`,
    });
  });
  return diagnostics;
}
