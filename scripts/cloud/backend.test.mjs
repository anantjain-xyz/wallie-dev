import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "wallie-cloud-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".wallie"));
  const selector = fileURLToPath(new URL("../native-supabase/mode.sh", import.meta.url));
  return {
    cwd,
    mode: (driver, command = "setup", override = "auto", target = "cloud") =>
      spawnSync(
        "bash",
        [
          "-c",
          'source "$1"; driver_stub=$2; docker() { echo "$driver_stub"; }; supabase_mode "$3" "$4"',
          "_",
          selector,
          driver,
          command,
          target,
        ],
        {
          cwd,
          env: { WALLIE_SUPABASE_MODE: override },
          encoding: "utf8",
        },
      ),
  };
}

test("cloud setup detects vfs and remembers the configured mode across restarts", (t) => {
  const { cwd, mode } = fixture(t);
  assert.equal(mode("vfs").stdout.trim(), "native");
  assert.equal(mode("overlay2").stdout.trim(), "docker");
  writeFileSync(join(cwd, ".wallie/supabase-mode"), "native\n");
  assert.equal(mode("overlay2", "dev").stdout.trim(), "native");
  assert.equal(mode("vfs", "db", "docker").stdout.trim(), "docker");
  assert.equal(mode("overlay2", "setup", "native").stdout.trim(), "native");
  assert.equal(mode("vfs", "dev", "invalid").status, 1);
});

test("Amp defaults to native even with Docker available and resumes the saved choice", (t) => {
  const { cwd, mode } = fixture(t);
  for (const driver of ["", "vfs", "overlay2"]) {
    assert.equal(mode(driver, "setup", "auto", "amp").stdout.trim(), "native");
  }
  assert.equal(mode("", "setup", "docker", "amp").stdout.trim(), "docker");
  writeFileSync(join(cwd, ".wallie/supabase-mode"), "docker\n");
  assert.equal(mode("", "resume", "auto", "amp").stdout.trim(), "docker");
  assert.equal(mode("", "setup", "auto", "amp").stdout.trim(), "native");
});

test("native dev fails before launching the worker on conflicting local settings", (t) => {
  const { cwd } = fixture(t);
  mkdirSync(join(cwd, ".wallie/native"));
  writeFileSync(
    join(cwd, ".wallie/native/app.env"),
    "export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54521\nexport WALLIE_SANDBOX_IMPL=fake\n",
  );
  writeFileSync(join(cwd, ".env.local"), "NEXT_PUBLIC_SUPABASE_URL=https://example.org\n");
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./start.mjs", import.meta.url)), "--native"],
    { cwd, env: {}, encoding: "utf8", timeout: 5000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Conflicting NEXT_PUBLIC_SUPABASE_URL/);
});
