import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

import { OpenCodeRunner } from "./opencode";
import { collectEvents } from "./runner-launch.fixtures";
import { harnessPath } from "./test-helpers";

/** Runs the launch script for real on a machine whose /etc and /Library are under `root`. */
class MachineSandbox extends FakeSandbox {
  constructor(
    private readonly root: string,
    private readonly inherited: NodeJS.ProcessEnv,
  ) {
    super();
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    const handle = await super.exec(cmd, args, opts);
    if (cmd !== "bash") return handle;
    const { status } = spawnSync(
      cmd,
      args.map((arg) =>
        arg
          .replaceAll("/etc/opencode", `${this.root}/etc/opencode`)
          .replaceAll("/Library/", `${this.root}/Library/`),
      ),
      { cwd: join(this.root, "repo"), env: { ...this.inherited, ...opts.env } },
    );
    return { ...handle, exitCode: Promise.resolve(status ?? 1) };
  }

  override async writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    await super.writeFile(path, data, opts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, opts);
  }
}

describe("OpenCode MCP configuration found on the machine", () => {
  // Where each kind of configuration lives on this machine; "content" is inline.
  const PLACES = {
    content: undefined,
    "custom directory": "custom-directory/opencode.json",
    "custom file": "custom-file.json",
    global: "xdg/opencode/opencode.json",
    managed: "etc/opencode/opencode.json",
    "managed preferences": "Library/Managed Preferences/ai.opencode.managed.plist",
    "managed support": "Library/Application Support/opencode/opencode.json",
    "managed user preferences": `Library/Managed Preferences/${userInfo().username}/ai.opencode.managed.plist`,
    project: "repo/opencode.json",
    "project directory": "repo/.opencode/opencode.json",
  };
  type Place = keyof typeof PLACES;
  const isManaged = (place: Place) => place.startsWith("managed");
  const DECLARED = '{"mcp":{"machine-server":{"type":"local","command":["tool"]}}}';

  let base: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "wallie-opencode-config-")));
  });
  afterAll(() => rmSync(base, { force: true, recursive: true }));

  // OpenCode's documented lookup: https://opencode.ai/docs/config/
  const stub = (loaded: string) => `#!/bin/sh
[ "$1" = run ] || exit 0
exec > ${loaded}
echo started
cat "\${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json" "$OPENCODE_CONFIG" "$OPENCODE_CONFIG_DIR/opencode.json" 2>/dev/null
[ -n "$OPENCODE_DISABLE_PROJECT_CONFIG" ] || cat opencode.json .opencode/opencode.json 2>/dev/null
printf '%s' "$OPENCODE_CONFIG_CONTENT"
`;

  async function launch(places: readonly Place[]) {
    const root = mkdtempSync(join(base, "machine-"));
    const loaded = join(root, "loaded");
    for (const path of ["repo", "home", "bin"]) mkdirSync(join(root, path));
    for (const place of places) {
      const path = PLACES[place];
      if (!path) continue;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), DECLARED);
    }
    writeFileSync(join(root, "bin/opencode"), stub(loaded));
    chmodSync(join(root, "bin/opencode"), 0o755);
    writeFileSync(join(root, "home/.bash_profile"), `export PATH="${root}/bin:$PATH"\n`);
    const sandbox = new MachineSandbox(root, {
      HOME: join(root, "home"),
      NODE_ENV: "test",
      OPENCODE_CONFIG: join(root, "custom-file.json"),
      OPENCODE_CONFIG_CONTENT: places.includes("content") ? DECLARED : "",
      OPENCODE_CONFIG_DIR: join(root, "custom-directory"),
      PATH: process.env.PATH,
      XDG_CONFIG_HOME: join(root, "xdg"),
    });
    await collectEvents(
      new OpenCodeRunner({ credential: { secret: "zen-key" }, model: "opencode/model" }),
      sandbox,
    );
    rmSync(dirname(harnessPath(sandbox, "prompt.txt")), { force: true, recursive: true });
    return existsSync(loaded) ? readFileSync(loaded, "utf8") : undefined;
  }

  // Fix: 036bc144 (#666)
  it("either is not read by the started OpenCode or, when managed, keeps it from starting", async () => {
    const kinds = Object.keys(PLACES) as Place[];
    for (const place of kinds) {
      const loaded = await launch([place]);
      expect({ place, read: loaded?.includes("machine-server") ?? false }).toEqual({
        place,
        read: false,
      });
      expect({ place, started: loaded !== undefined }).toEqual({
        place,
        started: !isManaged(place),
      });
    }
    await fc.assert(
      fc.asyncProperty(fc.subarray(kinds), async (places) => {
        const loaded = await launch(places);
        expect(loaded !== undefined).toBe(!places.some(isManaged));
        expect(loaded ?? "").not.toContain("machine-server");
      }),
      { numRuns: 15 },
    );
  }, 60_000);
});
