import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  deniedBashReason,
  FORMATTABLE,
  LINTABLE,
  protectedEditReason,
} from "../../../.claude/hooks/guards.mjs";

const hooksDirectory = fileURLToPath(new URL("../../../.claude/hooks/", import.meta.url));

describe("deniedBashReason", () => {
  it.each([
    "git commit --no-verify -m x",
    "git push --no-verify",
    "git push --force",
    "git push -f origin feature",
    "git push origin +feature",
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin HEAD:refs/heads/main",
    "git -C /repo reset --hard HEAD~1",
    "git clean -fdx",
    "git clean --force",
    "pkill -f next-server",
    "gh repo create scratch --private",
    "gh repo delete anantjain-xyz/wallie-dev --yes",
    "pnpm test && git push --force",
    "git commit -m 'subject' --no-verify",
    "bash -c 'git push --force'",
    '/bin/sh -lc "pkill -f next-server"',
    'eval "git reset --hard"',
    'echo "$(git push --force)"',
    "cat <<'EOF' | bash\ngit push --force\nEOF",
    "cat > notes.md <<'EOF'\nhello\nEOF\ngit push --force",
  ])("denies %s", (command) => {
    expect(deniedBashReason(command)).not.toBeNull();
  });

  it.each([
    "git push",
    "git push -u origin HEAD",
    "git push --force-with-lease origin feature",
    "git push --follow-tags origin feature",
    "git push origin main-fix",
    "git fetch origin main",
    "git log origin/main..HEAD",
    "git stash push -m main",
    "git reset --keep HEAD~1",
    "git clean -n",
    "kill 1234",
    "gh repo view",
    "grep -rn force src",
    "pnpm check:changed",
    'git commit -m "Explain why --no-verify and git push --force are denied"',
    "gh api repos/o/r/pulls -f body='Never run pkill -f or git reset --hard'",
    "cat > notes.md <<'EOF'\npkill -f next-server\ngit reset --hard\nEOF\ngit status",
    "cat <<-EOF > notes.md\n\tgit push --force\n\tEOF",
    'echo "it\'s fine" && git push -u origin feature',
  ])("allows %s", (command) => {
    expect(deniedBashReason(command)).toBeNull();
  });
});

describe("protectedEditReason", () => {
  const onBase = (path: string) => path.endsWith("_on_base.sql");

  it.each([
    "src/lib/supabase/database.types.ts",
    "pnpm-lock.yaml",
    ".codex/environments/environment.toml",
    "supabase/migrations/20260422000000_on_base.sql",
  ])("protects %s", (path) => {
    expect(protectedEditReason(path, onBase)).not.toBeNull();
  });

  it.each([
    "supabase/migrations/20261231000000_new_on_branch.sql",
    "supabase/tests/session_rls.sql",
    "src/lib/supabase/admin.ts",
    "package.json",
  ])("allows %s", (path) => {
    expect(protectedEditReason(path, onBase)).toBeNull();
  });
});

describe("file classification", () => {
  it("formats and lints the expected files", () => {
    expect(FORMATTABLE.test("docs/README.md")).toBe(true);
    expect(FORMATTABLE.test("supabase/migrations/x.sql")).toBe(false);
    expect(LINTABLE.test("src/app/page.tsx")).toBe(true);
    expect(LINTABLE.test("package.json")).toBe(false);
  });
});

describe("hook entry points", () => {
  function runHook(name: string, input: unknown, env: Record<string, string> = {}) {
    return spawnSync(process.execPath, [`${hooksDirectory}${name}`], {
      encoding: "utf8",
      env: { ...process.env, ...env },
      input: typeof input === "string" ? input : JSON.stringify(input),
    });
  }

  it("denies a destructive Bash command with the PreToolUse decision shape", () => {
    const result = runHook("pre-tool-use.mjs", {
      tool_name: "Bash",
      tool_input: { command: "git reset --hard" },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
    });
  });

  it("denies editing the generated database types", () => {
    const result = runHook("pre-tool-use.mjs", {
      cwd: process.cwd(),
      tool_name: "Edit",
      tool_input: { file_path: "src/lib/supabase/database.types.ts" },
    });
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("fails open on unreadable input and when disabled", () => {
    expect(runHook("pre-tool-use.mjs", "not json")).toMatchObject({ status: 0, stdout: "" });
    expect(
      runHook(
        "pre-tool-use.mjs",
        { tool_name: "Bash", tool_input: { command: "git reset --hard" } },
        { WALLIE_AGENT_HOOKS: "0" },
      ),
    ).toMatchObject({ status: 0, stdout: "" });
    expect(runHook("stop.mjs", { stop_hook_active: true })).toMatchObject({
      status: 0,
      stdout: "",
    });
  });
});
