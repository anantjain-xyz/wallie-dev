import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  deniedBashReason,
  dependencyFingerprint,
  FORMATTABLE,
  LINTABLE,
  originBranch,
  protectedEditReason,
} from "../../../.claude/hooks/guards.mjs";
import { withoutRepositoryGitEnv } from "./git-environment";
import { git } from "./git-fixture.fixtures";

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
    'git push origin "main"',
    "git push origin 'HEAD:main'",
    "git push origin '+HEAD'",
    'git push origin "+"HEAD',
    'git push "--force"',
    'git reset "--hard"',
    'git commit "--no-verify" -m "two words"',
    `bash -c 'git push origin "main"'`,
    'bash <<EOF\ngit reset "--hard"\nEOF',
    'git push origin main "stash"',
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
    'git push -u "origin" "feature"',
    'git commit -m "main" && git push',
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

describe("originBranch", () => {
  it.each([
    ["origin/main", "main"],
    ["origin/release/2026-12", "release/2026-12"],
  ])("reads the branch of %s", (ref, branch) => {
    expect(originBranch(ref)).toBe(branch);
  });

  it.each(["main", "upstream/main", "origin/", "origin/../main", "origin/a..b", "origin/-x", "v1"])(
    "leaves %s alone",
    (ref) => {
      expect(originBranch(ref)).toBeNull();
    },
  );
});

describe("dependencyFingerprint", () => {
  const base = dependencyFingerprint([
    ["package.json", "{}"],
    ["pnpm-lock.yaml", "lockfileVersion: 9"],
    ["pnpm-workspace.yaml", null],
  ]);

  it("is stable for the same inputs", () => {
    expect(
      dependencyFingerprint([
        ["package.json", Buffer.from("{}")],
        ["pnpm-lock.yaml", "lockfileVersion: 9"],
        ["pnpm-workspace.yaml", null],
      ]),
    ).toBe(base);
  });

  it("changes when a file changes, appears, or moves to another name", () => {
    const variants = [
      dependencyFingerprint([
        ["package.json", "{}"],
        ["pnpm-lock.yaml", "lockfileVersion: 10"],
        ["pnpm-workspace.yaml", null],
      ]),
      dependencyFingerprint([
        ["package.json", "{}"],
        ["pnpm-lock.yaml", "lockfileVersion: 9"],
        ["pnpm-workspace.yaml", ""],
      ]),
      dependencyFingerprint([
        ["package.json", "lockfileVersion: 9"],
        ["pnpm-lock.yaml", "{}"],
        ["pnpm-workspace.yaml", null],
      ]),
    ];
    expect(new Set([base, ...variants]).size).toBe(4);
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

describe("SessionStart hook", () => {
  const roots: string[] = [];
  // Under the pre-push hook this process inherits GIT_DIR; the fixtures and the
  // hook must not, or they would act on this repository.
  const gitEnv = withoutRepositoryGitEnv(process.env);

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
  });

  // A remote whose main moved on after the checkout was cloned, like a cloud
  // container restored from an older snapshot.
  function staleCheckout() {
    const root = mkdtempSync(join(tmpdir(), "wallie-session-start-"));
    roots.push(root);
    const source = join(root, "source");
    const checkout = join(root, "checkout");
    git(root, "init", "--bare", "--quiet", "--initial-branch=main", "remote.git");
    git(root, "init", "--quiet", "--initial-branch=main", "source");
    git(source, "remote", "add", "origin", join(root, "remote.git"));
    writeFileSync(join(source, "README.md"), "one\n");
    git(source, "add", "README.md");
    git(source, "commit", "--quiet", "--message", "one");
    git(source, "push", "--quiet", "origin", "main");
    git(root, "clone", "--quiet", join(root, "remote.git"), "checkout");
    writeFileSync(join(source, "README.md"), "two\n");
    git(source, "commit", "--quiet", "--all", "--message", "two");
    git(source, "push", "--quiet", "origin", "main");
    return { checkout, latest: git(source, "rev-parse", "HEAD") };
  }

  function runSessionStart(cwd: string, env: Record<string, string>) {
    return spawnSync(process.execPath, [`${hooksDirectory}session-start.mjs`], {
      encoding: "utf8",
      env: { ...gitEnv, MIGRATIONS_BASE_REF: "origin/main", WALLIE_AGENT_HOOKS: "1", ...env },
      input: JSON.stringify({ cwd, hook_event_name: "SessionStart", source: "startup" }),
    });
  }

  it("refreshes a stale base branch in a cloud session and says so", () => {
    const { checkout, latest } = staleCheckout();
    expect(git(checkout, "rev-parse", "origin/main")).not.toBe(latest);

    const result = runSessionStart(checkout, { CLAUDE_CODE_REMOTE: "true" });

    expect(result.status).toBe(0);
    expect(git(checkout, "rev-parse", "origin/main")).toBe(latest);
    // The checked-out branch itself is left alone.
    expect(git(checkout, "rev-parse", "HEAD")).not.toBe(latest);
    const output = JSON.parse(result.stdout);
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toContain(
      `origin/main was stale in this container and is now ${latest.slice(0, 12)}`,
    );
  });

  it("keeps the merge base of a shallow checkout whose base moved far ahead", () => {
    const root = mkdtempSync(join(tmpdir(), "wallie-session-start-"));
    roots.push(root);
    const source = join(root, "source");
    const checkout = join(root, "checkout");
    const commit = (cwd: string, message: string) =>
      git(cwd, "commit", "--quiet", "--allow-empty", "--message", message);
    git(root, "init", "--bare", "--quiet", "--initial-branch=main", "remote.git");
    git(root, "init", "--quiet", "--initial-branch=main", "source");
    git(source, "remote", "add", "origin", join(root, "remote.git"));
    for (let index = 0; index < 5; index += 1) commit(source, `base ${index}`);
    git(source, "push", "--quiet", "origin", "main");
    // file:// makes the clone honor --depth, as a cloud checkout does.
    git(root, "clone", "--quiet", "--depth", "2", `file://${join(root, "remote.git")}`, "checkout");
    git(checkout, "switch", "--quiet", "--create", "feature");
    commit(checkout, "feature work");
    const forkPoint = git(checkout, "merge-base", "HEAD", "origin/main");
    // More new base commits than a fixed fetch depth of 50 would bridge, written
    // in one process.
    const later = Array.from({ length: 60 }, (_, index) => {
      const message = `later ${index}`;
      return [
        "commit refs/heads/main",
        "committer Fixture <fixture@example.test> 1700000000 +0000",
        `data ${message.length}`,
        message,
        ...(index === 0 ? ["from refs/heads/main^0"] : []),
        "",
      ].join("\n");
    }).join("");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: source, env: gitEnv, input: later });
    git(source, "push", "--quiet", "origin", "main");

    expect(runSessionStart(checkout, { CLAUDE_CODE_REMOTE: "true" }).status).toBe(0);

    expect(git(checkout, "rev-parse", "origin/main")).toBe(git(source, "rev-parse", "HEAD"));
    expect(git(checkout, "merge-base", "HEAD", "origin/main")).toBe(forkPoint);
    expect(git(checkout, "rev-parse", "--is-shallow-repository")).toBe("true");
  });

  it("stays silent when the base branch is already current", () => {
    const { checkout } = staleCheckout();
    git(checkout, "fetch", "--quiet", "origin");

    expect(runSessionStart(checkout, { CLAUDE_CODE_REMOTE: "true" })).toMatchObject({
      status: 0,
      stdout: "",
    });
  });

  it.each([
    ["outside a cloud session", { CLAUDE_CODE_REMOTE: "" }],
    ["when hooks are disabled", { CLAUDE_CODE_REMOTE: "true", WALLIE_AGENT_HOOKS: "0" }],
    ["when opted out", { CLAUDE_CODE_REMOTE: "true", WALLIE_AGENT_SESSION_START: "0" }],
  ])("does nothing %s", (_, env) => {
    const { checkout, latest } = staleCheckout();

    expect(runSessionStart(checkout, env)).toMatchObject({ status: 0, stdout: "" });
    expect(git(checkout, "rev-parse", "origin/main")).not.toBe(latest);
  });
});
