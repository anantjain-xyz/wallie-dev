// Offline migration hygiene for supabase/migrations (`pnpm check:migrations`):
// naming, unique versions, and, against the merge-base with the base branch,
// immutability of existing migrations, ordering of added ones, and a squawk
// lint of added ones (configured in .squawk.toml). Rules live in
// src/lib/verification/migration-hygiene.ts.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkLintIgnoreReasons,
  checkMigrationNames,
  checkMigrationsAgainstBase,
  gitBlobId,
  type MigrationDiagnostic,
  type MigrationFile,
  type MigrationSquash,
  migrationsDirectory,
  migrationSquashManifestPath,
  parseMigrationSquash,
  resolveMigrationsBaseRef,
  squawkDiagnostics,
} from "../src/lib/verification/migration-hygiene";

export type CheckMigrationsResult = Readonly<{
  diagnostics: readonly MigrationDiagnostic[];
  /** Problems with the check itself, e.g. an unresolvable base ref in CI. */
  errors: readonly string[];
  notes: readonly string[];
  warnings: readonly string[];
}>;

function git(projectDirectory: string, args: readonly string[]) {
  return execFileSync("git", args, {
    cwd: projectDirectory,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(projectDirectory: string, args: readonly string[]) {
  try {
    return git(projectDirectory, args).trim();
  } catch {
    return null;
  }
}

function readBaseMigrations(projectDirectory: string, commit: string): MigrationFile[] {
  const output = git(projectDirectory, ["ls-tree", "-z", commit, "--", `${migrationsDirectory}/`]);
  const files: MigrationFile[] = [];
  for (const entry of output.split("\0")) {
    if (!entry) continue;
    // <mode> SP <type> SP <object> TAB <path>
    const tab = entry.indexOf("\t");
    const [, type, blobId] = entry.slice(0, tab).split(" ");
    if (type !== "blob") continue;
    files.push({ blobId, name: entry.slice(tab + 1).slice(migrationsDirectory.length + 1) });
  }
  return files;
}

function readSquashManifest(projectDirectory: string): MigrationSquash | null {
  const path = resolve(projectDirectory, migrationSquashManifestPath);
  return existsSync(path) ? parseMigrationSquash(readFileSync(path, "utf8")) : null;
}

/** Lint the given migrations with squawk; it exits 1 when it reports findings. */
function lintMigrations(projectDirectory: string, names: readonly string[]) {
  const binary = resolve(projectDirectory, "node_modules", ".bin", "squawk");
  if (!existsSync(binary)) {
    throw new Error("squawk is not installed; run `pnpm install`.");
  }
  const args = [
    "--config",
    resolve(projectDirectory, ".squawk.toml"),
    "--reporter",
    "json",
    ...names.map((name) => `${migrationsDirectory}/${name}`),
  ];
  try {
    return execFileSync(binary, args, {
      cwd: projectDirectory,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const { status, stdout, stderr } = error as {
      status?: number;
      stdout?: string;
      stderr?: string;
    };
    if (status === 1 && stdout) return stdout;
    throw new Error(`squawk failed: ${stderr || String(error)}`, { cause: error });
  }
}

export function checkMigrations(
  projectDirectory = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): CheckMigrationsResult {
  const errors: string[] = [];
  const notes: string[] = [];
  const warnings: string[] = [];
  const directory = resolve(projectDirectory, migrationsDirectory);
  const entries = readdirSync(directory, { withFileTypes: true });

  // Directories get a trailing slash so they are reported as unexpected entries.
  const diagnostics = checkMigrationNames(
    entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)),
  );

  const baseRef = resolveMigrationsBaseRef(env);
  const baseCommit = tryGit(projectDirectory, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${baseRef}^{commit}`,
  ]);
  const mergeBase = baseCommit && tryGit(projectDirectory, ["merge-base", "HEAD", baseCommit]);
  if (!mergeBase) {
    const reason = baseCommit
      ? `no merge-base between HEAD and ${baseRef} (shallow clone?)`
      : `base ref ${baseRef} does not resolve to a commit`;
    const message = `Could not resolve the migration base: ${reason}. Immutability and ordering checks were skipped. Fetch the base branch (e.g. \`git fetch origin main\`) or set MIGRATIONS_BASE_REF.`;
    if (env.CI === "true") errors.push(message);
    else warnings.push(message);
    return { diagnostics, errors, notes, warnings };
  }

  const objectFormat = tryGit(projectDirectory, ["rev-parse", "--show-object-format"]);
  const algorithm = objectFormat === "sha256" ? "sha256" : "sha1";
  const current = entries
    .filter((entry) => entry.isFile())
    .map((entry) => ({
      blobId: gitBlobId(readFileSync(resolve(directory, entry.name)), algorithm),
      name: entry.name,
    }));
  const base = readBaseMigrations(projectDirectory, mergeBase);
  const squash = readSquashManifest(projectDirectory);
  diagnostics.push(...checkMigrationsAgainstBase(base, current, squash));
  const baseNames = new Set(base.map((file) => file.name));
  const added = current
    .map((file) => file.name)
    .filter((name) => name.endsWith(".sql") && !baseNames.has(name))
    .sort();
  if (added.length > 0) {
    diagnostics.push(...squawkDiagnostics(lintMigrations(projectDirectory, added)));
    for (const name of added) {
      diagnostics.push(
        ...checkLintIgnoreReasons(name, readFileSync(resolve(directory, name), "utf8")),
      );
    }
  }
  notes.push(
    `Compared against ${baseRef} at merge-base ${mergeBase.slice(0, 12)} (${base.length} base migrations); linted ${added.length} added migration(s) with squawk.`,
  );
  return { diagnostics, errors, notes, warnings };
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const { diagnostics, errors, notes, warnings } = checkMigrations();
  for (const warning of warnings) console.warn(`Warning: ${warning}`);
  for (const error of errors) console.error(`Error: ${error}`);
  if (diagnostics.length > 0) {
    console.error(`Migration hygiene failed (${diagnostics.length} problem(s)):`);
    for (const { code, message } of diagnostics) console.error(`- [${code}] ${message}`);
  }
  if (diagnostics.length > 0 || errors.length > 0) {
    process.exitCode = 1;
  } else {
    for (const note of notes) console.log(note);
    console.log(
      warnings.length > 0
        ? "Migration names and versions verified; base-branch checks were skipped (see warning)."
        : "Migration hygiene verified.",
    );
  }
}
