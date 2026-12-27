import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, vi } from "vitest";

import type { GitExecutor, SourceGitWorkspace } from "@/lib/pipeline/source-delivery-git-core";

export const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Runs real Git in throwaway workspaces under `root`, with `remoteUrl` served by the bare repository `remote`. */
export function isolatedGit(root: string, remote: string, remoteUrl: string) {
  const workspaces: SourceGitWorkspace[] = [];
  const dependencies = {
    execGit: vi.fn<GitExecutor>((args, options) =>
      promisify(execFile)(
        "git",
        args.map((arg) => (arg === remoteUrl ? `file://${remote}` : arg)),
        { ...options, encoding: "utf8" },
      ),
    ),
    createWorkspace: vi.fn(async () => {
      const path = mkdtempSync(join(root, "isolated-"));
      const workspace = {
        path,
        writeBundle: vi.fn(async () => {}),
        close: vi.fn(async () => rmSync(path, { recursive: true, force: true })),
      };
      workspaces.push(workspace);
      return workspace;
    }),
  };
  return {
    dependencies,
    pushes: () => dependencies.execGit.mock.calls.filter(([args]) => args[0] === "push"),
    expectClean: () => {
      for (const workspace of workspaces) {
        expect(workspace.close).toHaveBeenCalledTimes(1);
        expect(existsSync(workspace.path)).toBe(false);
      }
    },
  };
}
