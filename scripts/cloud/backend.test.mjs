import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("native dev fails before launching the worker on conflicting local settings", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "wallie-cloud-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".wallie/native"), { recursive: true });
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
