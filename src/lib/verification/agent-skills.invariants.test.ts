import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { deniedBashReason } from "../../../.claude/hooks/guards.mjs";

import { withoutRepositoryGitEnv } from "./git-environment";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const gitEnv = withoutRepositoryGitEnv(process.env);
// Bash can read bashrc even for `bash -c` when its stdin is a socket, as Node's is.
const NO_STARTUP_FILES = ["--noprofile", "--norc"];

const skills = execFileSync("git", ["ls-files", "*SKILL.md"], {
  cwd: root,
  encoding: "utf8",
  env: gitEnv,
})
  .trim()
  .split("\n")
  .map((path) => {
    const text = readFileSync(join(root, path), "utf8");
    const blocks = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1]!);
    // One line per command, so an option on a continuation line is seen too.
    const commands = blocks.map((block) => block.replace(/\\\n\s*/g, " "));
    return { path, text, blocks, commands };
  });

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args],
    { cwd, encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
}

function withDirectory<T>(run: (directory: string) => T): T {
  const directory = mkdtempSync(join(tmpdir(), "wallie-skill-"));
  try {
    return run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

describe("agent skill commands", () => {
  // Fix: 9a67bf67 (#1154)
  it("no fenced command in any tracked skill matches the repository's denied commands: --no-verify, hard resets, forced cleans and forced pushes", () => {
    expect(skills.length).toBeGreaterThan(10);
    const denied = skills.flatMap(({ path, commands }) =>
      commands.flatMap((block) => {
        const reason = deniedBashReason(block);
        return reason === null ? [] : [`${path}: ${reason}`];
      }),
    );
    expect(denied).toEqual([]);
  });

  // Fix: 9a67bf67 (#1154)
  it("every git reset a skill runs keeps all uncommitted work, whatever is dirty", () => {
    const resets = skills.flatMap(({ commands }) =>
      commands.flatMap((block) => [...block.matchAll(/^\s*(git reset\b.*)$/gm)].map((m) => m[1]!)),
    );
    expect(resets.length).toBeGreaterThan(0);
    // A reset in any other position (after `&&`, `git -C`) would escape this test.
    const mentions = skills.flatMap(({ commands }) =>
      commands.flatMap((block) => block.match(/\bgit\b[^\n;&|]*\breset\b/g) ?? []),
    );
    expect(resets.length).toBe(mentions.length);
    const content = fc.string({ minLength: 1, maxLength: 20 }).map((text) => `edited ${text}\n`);
    withDirectory((directory) => {
      git(directory, "init", "--quiet", "--initial-branch=main");
      const shot = ".symphony/screenshots/01.png";
      writeFileSync(join(directory, "app.ts"), "app\n");
      writeFileSync(join(directory, "lib.ts"), "lib\n");
      git(directory, "add", ".");
      git(directory, "commit", "--quiet", "-m", "work");
      mkdirSync(join(directory, ".symphony/screenshots"), { recursive: true });
      writeFileSync(join(directory, shot), "png\n");
      git(directory, "add", ".");
      git(directory, "commit", "--quiet", "-m", "temporary screenshots");
      const tip = git(directory, "rev-parse", "HEAD").trim();
      // So a reset to the base branch resolves here too.
      git(directory, "update-ref", "refs/remotes/origin/main", "HEAD~1");

      fc.assert(
        fc.property(
          fc.constantFrom(...resets),
          // At least one tracked file is dirty, staged or not; "new.ts" is untracked.
          fc.dictionary(
            fc.constantFrom("app.ts", "lib.ts", shot),
            fc.tuple(content, fc.boolean()),
            {
              minKeys: 1,
            },
          ),
          fc.option(content, { nil: undefined }),
          (command, edits, untracked) => {
            git(directory, "reset", "--quiet", "--hard", tip);
            rmSync(join(directory, "new.ts"), { force: true });
            const expected: Record<string, string> = {};
            for (const [path, [text, staged]] of Object.entries(edits)) {
              writeFileSync(join(directory, path), text);
              if (staged) git(directory, "add", path);
              expected[path] = text;
            }
            if (untracked !== undefined) {
              writeFileSync(join(directory, "new.ts"), untracked);
              expected["new.ts"] = untracked;
            }
            // A refusal is fine; losing an edit is not.
            spawnSync("bash", [...NO_STARTUP_FILES, "-c", command], {
              cwd: directory,
              env: gitEnv,
            });
            const survived = Object.fromEntries(
              Object.keys(expected).map((path) => {
                const file = join(directory, path);
                return [path, existsSync(file) ? readFileSync(file, "utf8") : null];
              }),
            );
            expect(survived).toEqual(expected);
          },
        ),
        { numRuns: 25 },
      );
    });
  }, 30_000);
});

describe("remote sources in agent skills", () => {
  // Hosts that serve a repository file at a branch, tag or commit.
  const REPOSITORY_FILE =
    /^https:\/\/(?:raw\.githubusercontent\.com\/[^/]+\/[^/]+|github\.com\/[^/]+\/[^/]+\/(?:raw|blob))\/([^/]+)\//;
  const NOT_INSTRUCTIONS = new Map([
    ["https://api.linear.app/graphql", "API endpoint: returns issue data"],
    [
      "https://raw.githubusercontent.com/<owner>/<repo>/<sha>/.github/pr-assets/<file>",
      "template for a screenshot the agent itself pushed",
    ],
    ["https://github\\.com/[^", "regular expression inside the ui-proof command"],
  ]);

  // Fix: 9a67bf67 (#1154)
  it("every URL in a tracked skill is pinned to a full commit SHA or is a named non-instruction URL", () => {
    const urls = skills.flatMap(({ path, text }) =>
      [...text.matchAll(/https?:\/\/[^\s`"')\]]+/g)].map((match) => ({ path, url: match[0] })),
    );
    expect(urls.length).toBeGreaterThan(0);
    const unpinned = urls.filter(
      ({ url }) =>
        !NOT_INSTRUCTIONS.has(url) && !/^[0-9a-f]{40}$/.test(REPOSITORY_FILE.exec(url)?.[1] ?? ""),
    );
    expect(unpinned).toEqual([]);
  });
});

describe("ui-proof skill, re-saving a PR description", () => {
  const skill = skills.find(({ path }) => path === ".claude/skills/ui-proof/SKILL.md")!;

  /** Runs the skill's own re-save commands against a stub `gh`; returns what GitHub would store. */
  function resave(live: string) {
    // Without a command the agent saves back what it read.
    const command = skill.blocks.find((block) => block.includes("gh api -X PATCH"));
    if (command === undefined) return live;
    return withDirectory((directory) => {
      const stub = join(directory, "gh");
      writeFileSync(
        stub,
        `#!/usr/bin/env bash
for argument in "$@"; do
  case $argument in body=@*) cp "\${argument#body=@}" "$STUB/sent.md"; exit 0 ;; esac
done
cat "$STUB/github.md"
`,
      );
      chmodSync(stub, 0o755);
      writeFileSync(join(directory, "github.md"), live);
      const script = command
        .replaceAll("<scratch>", directory)
        .replaceAll("<owner>/<repo>", "owner/repo")
        .replaceAll("<n>", "1");
      const run = spawnSync("bash", [...NO_STARTUP_FILES, "-euo", "pipefail", "-c", script], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, STUB: directory },
      });
      const { error, status, stderr } = run;
      expect({ error, status, stderr }).toEqual({ error: undefined, status: 0, stderr: "" });
      return readFileSync(join(directory, "sent.md"), "utf8");
    });
  }

  const prose = fc
    .array(
      fc.constantFrom("Adds", "a", "`pnpm check`", "é", "$1", "1 < 2", "@x", "✓", "\\n", "&"),
      {
        minLength: 1,
        maxLength: 6,
      },
    )
    .map((words) => words.join(" "));
  const badge = (name: string) =>
    `<a href="https://app.greptile.com/${name}?id=1&amp;sig=a"><picture><source media="(prefers-color-scheme: dark)" srcset="https://greptile-static-assets.s3.amazonaws.com/badges/${name}Dark.svg?v=2"><img alt="${name}" src="https://greptile-static-assets.s3.amazonaws.com/badges/${name}.svg?v=2" align="right"></picture></a>`;
  const heading = fc
    .record({
      title: fc.oneof(
        fc.integer({ min: 0, max: 5 }).map((score) => `Confidence Score: ${score}/5`),
        fc.constantFrom("Findings", "Outside the diff"),
      ),
      badges: fc.array(fc.constantFrom("Retrigger", "ViewInGreptile", "FixAllInClaude"), {
        minLength: 1,
        maxLength: 3,
      }),
    })
    .map(({ title, badges }) => ({
      html: `<h2>${title}${badges.map(badge).join("")}</h2>`,
      markdown: `## ${title}`,
    }));
  const finding = fc
    .record({
      number: fc.integer({ min: 1, max: 12 }),
      priority: fc.integer({ min: 0, max: 3 }),
      title: prose,
      comment: fc.integer({ min: 1, max: 1e9 }),
    })
    .map(({ number, priority, title, comment }) => {
      const link = `https://github.com/owner/repo/pull/1#discussion_r${comment}`;
      return {
        html: `${number}. <img alt="P${priority}" src="https://greptile-static-assets.s3.amazonaws.com/badges/p${priority}.svg?v=9" align="top">&nbsp;**${title}** <a href="${link}">▶</a>`,
        markdown: `${number}. P${priority}: **${title}** ([comment](${link}))`,
      };
    });
  const plain = fc
    .oneof(prose, fc.constantFrom("", "<!-- greptile-risk -->", "<details><summary>x</summary>"))
    .map((line) => ({ html: line, markdown: line }));

  // Fix: 4940e003 (#1325)
  it("turns every Greptile heading and finding into plain Markdown and leaves every other line alone", () => {
    fc.assert(
      fc.property(
        fc.array(plain, { maxLength: 4 }),
        fc.oneof(heading, finding),
        fc.array(fc.oneof(heading, finding, plain), { maxLength: 8 }),
        (before, greptile, after) => {
          const lines = [...before, greptile, ...after];
          const live = lines.map(({ html }) => `${html}\n`).join("");
          expect(resave(live)).toBe(lines.map(({ markdown }) => `${markdown}\n`).join(""));
        },
      ),
      { numRuns: 40 },
    );
  }, 30_000);
});
