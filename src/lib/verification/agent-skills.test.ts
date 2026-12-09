// Skill lint (audit I5): repository skills under .agents/skills are loaded by
// agent runners, including Wallie's Pi runner when it works on this
// repository, so they must stay well-formed and must not point agents at
// commands, scripts or remote instructions that do not exist or are unpinned.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const skillsDirectory = join(root, ".agents/skills");
const packageScripts = Object.keys(
  (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: object }).scripts,
);
// Built-in pnpm commands that skills may name without a package script.
const pnpmCommands = new Set(["add", "exec", "install", "remove", "run", "dlx"]);

const skills = readdirSync(skillsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({
    name: entry.name,
    text: readFileSync(join(skillsDirectory, entry.name, "SKILL.md"), "utf8"),
  }));

function frontmatter(text: string) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  return match ? (parse(match[1]) as Record<string, unknown>) : null;
}

describe("repository skills", () => {
  it("exist", () => {
    expect(skills.length).toBeGreaterThan(0);
  });

  it.each(skills)("$name has frontmatter naming its directory", ({ name, text }) => {
    const meta = frontmatter(text);
    expect(meta?.name).toBe(name);
    expect(typeof meta?.description).toBe("string");
    expect((meta?.description as string).length).toBeGreaterThan(20);
  });

  it.each(skills)("$name names only package scripts that exist", ({ text }) => {
    const missing = [...text.matchAll(/\bpnpm (?:run )?([a-z][\w:-]*)/g)]
      .map((match) => match[1])
      .filter((script) => !pnpmCommands.has(script) && !packageScripts.includes(script));
    expect(missing).toEqual([]);
  });

  it.each(skills)("$name references skills that exist", ({ text }) => {
    const missing = [...text.matchAll(/`(symphony-[a-z-]+)` skill/g)]
      .map((match) => match[1])
      .filter((skill) => !existsSync(join(skillsDirectory, skill, "SKILL.md")));
    expect(missing).toEqual([]);
  });

  it.each(skills)("$name pins every remote instruction URL to a commit", ({ text }) => {
    const unpinned = [
      ...text.matchAll(/https:\/\/raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/([^/\s]+)\//g),
    ]
      .filter((match) => !/^[0-9a-f]{40}$/.test(match[1]))
      .map((match) => match[0]);
    expect(unpinned).toEqual([]);
  });

  // Prose may name these commands to forbid them; fenced commands must not run them.
  it.each(skills)("$name runs no hook bypass or destructive git command", ({ text }) => {
    const commands = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");
    expect(commands).not.toMatch(/git (?:commit|push)[^\n]*--no-verify/);
    expect(commands).not.toMatch(/git push[^\n]*--force(?!-with-lease)/);
    expect(commands).not.toMatch(/git reset --hard|git clean -[a-z]*f/);
  });
});
