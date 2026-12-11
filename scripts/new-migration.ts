// `pnpm db:migration:new <name>`: create an empty forward-only migration whose
// version sorts after every existing one (see nextMigrationVersion).
import { readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  migrationNamePattern,
  migrationsDirectory,
  migrationVersion,
  nextMigrationVersion,
} from "../src/lib/verification/migration-hygiene";

const name = process.argv[2];

if (process.argv.length !== 3 || !name || !migrationNamePattern.test(name)) {
  console.error(
    "Usage: pnpm db:migration:new <name>\n<name> must be lowercase snake_case starting with a letter, e.g. add_session_labels.",
  );
  process.exit(1);
}

const directory = resolve(process.cwd(), migrationsDirectory);
const existingVersions = readdirSync(directory).flatMap((file) => migrationVersion(file) ?? []);
const version = nextMigrationVersion(new Date(), existingVersions);
const relativePath = `${migrationsDirectory}/${version}_${name}.sql`;

try {
  // "wx" refuses to overwrite an existing file.
  // squawk's require-lock-timeout (see .squawk.toml) expects lock_timeout first.
  writeFileSync(
    resolve(process.cwd(), relativePath),
    `-- Migration: ${name}\n\nset lock_timeout = '5s';\n`,
    { flag: "wx" },
  );
} catch (error) {
  console.error(`Could not create ${relativePath}: ${String(error)}`);
  process.exit(1);
}

console.log(relativePath);
