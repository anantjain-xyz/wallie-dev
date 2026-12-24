import { spawnSync } from "node:child_process";
import { chownSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const overrides = ["unset", "auto", "native", "docker", "podman"];
const drivers = ["none", "vfs", "overlay2", "btrfs"];
const targets = ["cloud", "amp"];
const commands = ["setup", "resume", "db", "dev", "integration"];
const remembered = ["none", "native", "docker"];
const systems = ["Linux x86_64", "Darwin arm64"];
// Only root can also run the shell as somebody else.
const ownUid = process.getuid?.() ?? 1;
const users: [string, number][] =
  ownUid === 0
    ? [
        ["root", 0],
        ["a non-root user", 65_534],
      ]
    : [["a non-root user", ownUid]];

/** Runs supabase_mode once per case in one shell; docker and uname are stubs. */
const matrix = `
eval "$1"
docker() { [[ $docker_driver != none ]] && echo "$docker_driver"; }
uname() { echo "$system"; }
mkdir -p .wallie
for saved in ${remembered.join(" ")}; do
  if [[ $saved == none ]]; then rm -f .wallie/supabase-mode; else echo "$saved" > .wallie/supabase-mode; fi
  for override in ${overrides.join(" ")}; do
    if [[ $override == unset ]]; then unset WALLIE_SUPABASE_MODE; else WALLIE_SUPABASE_MODE=$override; fi
    for system in ${systems.map((system) => `"${system}"`).join(" ")}; do
      for docker_driver in ${drivers.join(" ")}; do for target in ${targets.join(" ")}; do
        for command in ${commands.join(" ")}; do
          mode=$(supabase_mode "$command" "$target" 2>/dev/null) || mode=error
          echo "$override|$docker_driver|$target|$command|$saved|$system|$mode"
        done
      done; done
    done
  done
done`;

describe("supabase_mode", () => {
  // Fix: 82419b4e (#1246)
  it.each(users)(
    "picks native or docker as documented for every override, storage driver, target, subcommand, saved mode and system, as %s",
    (_, uid) => {
      const directory = mkdtempSync(join(tmpdir(), "wallie-supabase-mode-"));
      try {
        if (uid !== ownUid) chownSync(directory, uid, uid);
        const selector = readFileSync("scripts/native-supabase/mode.sh", "utf8");
        const result = spawnSync("bash", ["-c", matrix, "_", selector], {
          cwd: directory,
          encoding: "utf8",
          env: { PATH: process.env.PATH, NODE_ENV: "test" },
          ...(uid === ownUid ? {} : { gid: uid, uid }),
        });
        expect(result.status, result.stderr).toBe(0);
        const cases = result.stdout.trim().split("\n");
        expect(new Set(cases).size).toBe(
          [overrides, drivers, targets, commands, remembered, systems].reduce(
            (product, values) => product * values.length,
            1,
          ),
        );

        const wrong = cases.filter((line) => {
          const [override, driver, target, command, saved, system, mode] = line.split("|");
          const expected = () => {
            if (override === "podman") return "error";
            if (override === "native" || override === "docker") return override;
            if (command !== "setup" && saved !== "none") return saved;
            // vfs copies every image layer, which fills the disk of a cloud machine.
            if (target === "amp" || driver === "vfs") return "native";
            // No daemon yet: a non-root Linux x86_64 machine is a Codex image build.
            return driver === "none" && system === "Linux x86_64" && uid !== 0
              ? "native"
              : "docker";
          };
          return mode !== expected();
        });
        expect(wrong).toEqual([]);
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
    20_000,
  );
});
