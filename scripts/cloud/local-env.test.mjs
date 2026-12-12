import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const status = {
  API_URL: "http://127.0.0.1:54321",
  DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  ANON_KEY: "public",
  SERVICE_ROLE_KEY: "private",
};
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "wallie-env-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    file: join(cwd, ".env.local"),
    run: (overrides = {}, env = {}) =>
      spawnSync(process.execPath, [fileURLToPath(new URL("./local-env.mjs", import.meta.url))], {
        cwd,
        env,
        input: JSON.stringify({ ...status, ...overrides }),
        encoding: "utf8",
      }),
  };
}
test("creates private local defaults once and keeps the encryption key", (t) => {
  const { file, run } = fixture(t);
  assert.equal(run().status, 0);
  const first = readFileSync(file, "utf8");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(first, /WALLIE_ENCRYPTION_KEY=[a-f0-9]{64}\n/);
  assert.match(first, /WALLIE_SANDBOX_IMPL=fake/);
  assert.equal(run().status, 0);
  assert.equal(readFileSync(file, "utf8"), first);
});
test("rejects remote services and conflicting overrides without writing", (t) => {
  const { file, run } = fixture(t);
  assert.equal(run({ API_URL: "https://example.org" }).status, 1);
  assert.equal(run({ DB_URL: "postgresql://example.org/postgres" }).status, 1);
  assert.equal(run({}, { WALLIE_SANDBOX_IMPL: "live" }).status, 1);
  assert.equal(existsSync(file), false);
  writeFileSync(file, "CUSTOM=keep");
  assert.equal(run().status, 1);
  assert.equal(readFileSync(file, "utf8"), "CUSTOM=keep");
});
