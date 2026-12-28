import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { prepareSessionSandbox, prepareUtilitySandboxNode } from "./setup";
import {
  SANDBOX_PROVIDER_IDS,
  type AgentProvider,
  type SandboxCheckoutMode,
  type SandboxHandle,
  type SandboxProvider,
} from "./types";

const AGENTS: AgentProvider[] = ["codex", "claude-code", "cursor", "opencode", "pi"];
const BRANCH = "wallie/test";
const SHA = "a".repeat(40);
const MODES: SandboxCheckoutMode[] = [{ kind: "fresh-branch" }, { kind: "checkpoint", sha: SHA }];

/** Shared objects Chromium links against, and the Amazon Linux 2023 package that ships each. */
const CHROMIUM_LIBRARIES = {
  "libasound.so.2": "alsa-lib",
  "libatk-1.0.so.0": "atk",
  "libatk-bridge-2.0.so.0": "at-spi2-atk",
  "libcairo.so.2": "cairo",
  "libcups.so.2": "cups-libs",
  "libdrm.so.2": "libdrm",
  "libXcomposite.so.1": "libXcomposite",
  "libXdamage.so.1": "libXdamage",
  "libXfixes.so.3": "libXfixes",
  "libXrandr.so.2": "libXrandr",
  "libxkbcommon.so.0": "libxkbcommon",
  "libgbm.so.1": "mesa-libgbm",
  "libnspr4.so": "nspr",
  "libnss3.so": "nss",
  "libpango-1.0.so.0": "pango",
};

/** What the three browser install commands leave behind outside Vercel. */
const BROWSER_INSTALLS = ["npm:playwright@^1.56.0", "chromium-deps", "chromium"];

type Image = {
  provider: SandboxProvider;
  /** Tools already on PATH in the image. */
  tools: Array<"corepack" | "gh" | "pnpm" | "sudo">;
  /** Whether the global bin directory is only writable by root. */
  corepackNeedsRoot?: boolean;
  oldNode?: boolean;
  /** The home directory, where setup saves the Git credentials, does not exist. */
  homeMissing?: boolean;
  /** A global Playwright package in the image, and what its Chromium does when launched. */
  playwright?: { chromium: "works" | "crashes" | "hangs"; version: string };
};

/** How long the fake hanging launch takes; far beyond the check's limit after TIMER_SHIM. */
const HANG_MS = 5_000;
/** Runs the check's own time limit 100 times faster. */
const TIMER_SHIM = `const real = setTimeout; globalThis.setTimeout = (run, ms) => real(run, ms / 100);`;

function fakePlaywright(chromium: NonNullable<Image["playwright"]>["chromium"], log: string) {
  return `
const mark = (event) => require("node:fs").writeFileSync(${JSON.stringify(log)} + "/" + event, "");
exports.chromium = {
  launch: async ({ headless }) => {
    if (!headless) throw new Error("no display");
    mark("chromium-launched");
    ${chromium === "crashes" ? 'throw new Error("libnss3.so: cannot open shared object file");' : ""}
    ${chromium === "hangs" ? `await require("node:timers/promises").setTimeout(${HANG_MS});` : ""}
    return { close: async () => mark("chromium-closed") };
  },
};`;
}

/**
 * A fresh provider image. Every command the setup scripts call is a shell
 * function with the package manager's own rules; installs leave marker files.
 */
const IMAGE_PRELUDE = `
mark() { : > "$STATE/$1"; }
has() { [[ -e "$STATE/$1" ]]; }
root() { [[ -n "\${AS_ROOT:-}" ]] || { echo "$1: permission denied" >&2; return 1; }; }
on_path() { /bin/ln -sf "$STATE/stub" "$BIN/$1"; }
[[ $TOOLS != *" sudo "* ]] || sudo() { local AS_ROOT=1; "$@"; }
[[ $TOOLS != *" corepack "* ]] || corepack() {
  [[ "$*" == "enable pnpm" ]] || return 1
  [[ $COREPACK_NEEDS_ROOT == false ]] || root corepack || return 1
  on_path pnpm
}
env() { while [[ "$1" == *=* ]]; do shift; done; "$@"; }
# Only the browser check passes an argument to its script. It runs for real, so that
# a fake success cannot stand in for the package, version and launch checks.
node() {
  [[ $OLD_NODE == false ]] || has npm:n:22 || return 1
  [[ $# -lt 3 ]] || "$REAL_NODE" "$@"
}
n() { has npm:n && mark "npm:n:$1"; }
npm() {
  [[ "$*" != "root -g" ]] || { echo "$GLOBAL_PACKAGES"; return; }
  local arg; for arg in "$@"; do mark "npm:\${arg//\\//_}"; done
}
playwright() {
  has "npm:playwright@^1.56.0" || return 127
  case "$1" in
    install-deps) root apt-get && mark chromium-deps ;;
    install) mark chromium ;;
  esac
}
git() {
  case "$*" in
    *rev-parse*) echo ${SHA} ;;
    *symbolic-ref*) echo ${BRANCH} ;;
  esac
}
curl() { :; }
bash() { :; }
mkdir() { :; }
rmdir() { :; }
chmod() { :; }
swapon() { :; }
fallocate() { :; }
mkswap() { :; }
grep() { return 1; }
if [[ $PROVIDER == vercel ]]; then
  dnf() {
    root dnf || return 1
    if [[ $1 == config-manager ]]; then
      has rpm:dnf-plugins-core || { echo "No such command: config-manager" >&2; return 1; }
      [[ $3 != https://cli.github.com/packages/rpm/gh-cli.repo ]] || mark gh-repository
      return 0
    fi
    shift
    while (($#)); do
      case "$1" in
        -y) ;;
        --repo) shift ;;
        gh)
          has gh-repository || { echo "No match for argument: gh" >&2; return 1; }
          on_path gh ;;
        *) mark "rpm:$1" ;;
      esac
      shift
    done
  }
else
  apt-get() {
    root apt-get || return 1
    [[ $1 != update ]] || { mark apt-lists; return 0; }
    has apt-lists || { echo "E: Unable to locate package gh" >&2; return 100; }
    [[ "$*" != *" gh"* ]] || on_path gh
  }
fi
`;

/** Runs setup against a fresh image and returns what a later agent command would find. */
async function onFreshImage(
  image: Image,
  setup: (handle: SandboxHandle) => Promise<void>,
): Promise<{ error: string | null; has: (marker: string) => boolean; pnpm: boolean; gh: boolean }> {
  const directory = mkdtempSync(join(tmpdir(), "wallie-setup-"));
  const bin = join(directory, "bin");
  const state = join(directory, "state");
  try {
    mkdirSync(bin);
    mkdirSync(state);
    writeFileSync(join(state, "stub"), "#!/bin/bash\n");
    chmodSync(join(state, "stub"), 0o755);
    const globalPackages = join(directory, "global packages");
    if (image.playwright) {
      const root = join(globalPackages, "playwright");
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ main: "index.js", version: image.playwright.version }),
      );
      writeFileSync(join(root, "index.js"), fakePlaywright(image.playwright.chromium, state));
    }
    writeFileSync(join(directory, "timer-shim.cjs"), TIMER_SHIM);
    const tools = ` ${image.tools.join(" ")} `;
    const env = {
      BIN: bin,
      COREPACK_NEEDS_ROOT: String(image.corepackNeedsRoot ?? false),
      GH_TOKEN: "token",
      GLOBAL_PACKAGES: globalPackages,
      HOME: image.homeMissing ? join(directory, "missing") : directory,
      NODE_OPTIONS:
        image.playwright?.chromium === "hangs"
          ? `--require=${join(directory, "timer-shim.cjs")}`
          : "",
      OLD_NODE: String(image.oldNode ?? false),
      PATH: bin,
      PROVIDER: image.provider,
      REAL_NODE: process.execPath,
      STATE: state,
      TOOLS: tools,
    };
    const preinstalled = image.tools.filter((tool) => tool === "gh" || tool === "pnpm");
    const prelude = [IMAGE_PRELUDE, ...preinstalled.map((tool) => `on_path ${tool}`)].join("\n");
    let booted = false;
    const handle: SandboxHandle = {
      exec: async (_cmd, args) => {
        const script = `${booted ? IMAGE_PRELUDE : prelude}\n${args.at(-1)}`;
        booted = true;
        const result = await new Promise<{ code: number; stderr: string; stdout: string }>(
          (resolve) => {
            execFile(
              "/bin/bash",
              ["--noprofile", "--norc", "-c", script],
              { cwd: directory, env: env as unknown as NodeJS.ProcessEnv },
              (error, stdout, stderr) =>
                resolve({ code: error ? Number(error.code) || 1 : 0, stderr, stdout }),
            );
          },
        );
        return {
          exitCode: Promise.resolve(result.code),
          kill: async () => undefined,
          logs: async function* () {},
          output: async () => ({ stderr: result.stderr, stdout: result.stdout }),
        };
      },
      id: "sandbox-1",
      readFile: async () => null,
      repoPath: join(directory, "repo"),
      stop: async () => undefined,
      writeFile: async () => undefined,
    };
    const error = await setup(handle).then(
      () => null,
      (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)),
    );
    const markers = new Set(
      [
        ...BROWSER_INSTALLS,
        "chromium-launched",
        "chromium-closed",
        ...Object.values(CHROMIUM_LIBRARIES).map((p) => `rpm:${p}`),
      ]
        // Read before the image is deleted.
        .filter((marker) => existsSync(join(state, marker))),
    );
    return {
      error,
      gh: existsSync(join(bin, "gh")),
      has: (marker) => markers.has(marker),
      pnpm: existsSync(join(bin, "pnpm")),
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function sessionSetup(
  provider: SandboxProvider,
  agentProvider: AgentProvider,
  mode: SandboxCheckoutMode,
) {
  return (handle: SandboxHandle) =>
    prepareSessionSandbox({
      handle,
      provider,
      repoAlreadyCloned: provider === "vercel" && mode.kind !== "checkpoint",
      request: {
        agentProvider,
        baseBranch: "main",
        branch: BRANCH,
        installationToken: "token",
        mode,
        repoFullName: "acme/app",
        sessionId: "session-1",
      },
    });
}

/** Runs `check` for every provider, agent CLI and checkout mode that can reach session setup. */
async function forEverySession(
  check: (
    provider: SandboxProvider,
    agent: AgentProvider,
    mode: SandboxCheckoutMode,
  ) => Promise<void>,
) {
  for (const provider of SANDBOX_PROVIDER_IDS) {
    for (const mode of MODES) {
      await Promise.all(AGENTS.map((agent) => check(provider, agent, mode)));
    }
  }
}

describe("session sandbox bootstrap", () => {
  // Fix: f163957d (#119)
  it("leaves every listed Chromium library installed next to the browser, for every provider, agent and checkout mode", async () => {
    await forEverySession(async (provider, agent, mode) => {
      const image = await onFreshImage(
        { provider, tools: ["sudo", "corepack"] },
        sessionSetup(provider, agent, mode),
      );
      const context = `${provider}, ${agent}, ${mode.kind}`;
      expect(image.error, context).toBeNull();
      expect(image.has("chromium"), context).toBe(true);
      const missing = Object.entries(CHROMIUM_LIBRARIES)
        .filter(([, rpm]) => !image.has("chromium-deps") && !image.has(`rpm:${rpm}`))
        .map(([library]) => `${library}: cannot open shared object file`);
      expect(missing.join("\n"), context).toBe("");
    });
  }, 60_000);

  it("fails when the Git credentials cannot be saved", async () => {
    const image = await onFreshImage(
      { homeMissing: true, provider: "e2b", tools: ["sudo", "corepack"] },
      sessionSetup("e2b", "codex", { kind: "fresh-branch" }),
    );
    expect(image.error).not.toBeNull();
  });

  describe("on an image with a global Playwright", () => {
    /** Sets up the image in every checkout mode and returns the browser installs it ran. */
    async function setUp(
      playwright: NonNullable<Image["playwright"]> | undefined,
      expected: { installs: string[]; launched: boolean; closed: boolean },
      providers: SandboxProvider[] = ["e2b", "daytona"],
    ) {
      for (const provider of providers) {
        for (const mode of MODES) {
          const image = await onFreshImage(
            { playwright, provider, tools: ["sudo", "corepack"] },
            sessionSetup(provider, "codex", mode),
          );
          expect(
            {
              closed: image.has("chromium-closed"),
              error: image.error,
              installs: BROWSER_INSTALLS.filter(image.has),
              launched: image.has("chromium-launched"),
            },
            `${provider}, ${mode.kind}`,
          ).toEqual({ error: null, ...expected });
        }
      }
    }

    it.each(["1.56.0", "1.66.1", "1.100.0"])(
      "skips the browser installs when Playwright %s launches Chromium",
      async (version) => {
        await setUp({ chromium: "works", version }, { closed: true, installs: [], launched: true });
      },
    );

    it.each(["crashes", "hangs"] as const)(
      "runs every browser install when Chromium %s",
      async (chromium) => {
        await setUp(
          { chromium, version: "1.66.1" },
          { closed: false, installs: BROWSER_INSTALLS, launched: true },
        );
      },
      60_000,
    );

    it.each(["1.55.9", "1.57.0-beta-1", "2.56.0"])(
      "runs every browser install when the package is version %s",
      async (version) => {
        await setUp(
          { chromium: "works", version },
          { closed: false, installs: BROWSER_INSTALLS, launched: false },
        );
      },
    );

    it("runs every browser install when no package is there", async () => {
      await setUp(undefined, { closed: false, installs: BROWSER_INSTALLS, launched: false });
    });

    it("does not check on Vercel, which always installs", async () => {
      await setUp(
        { chromium: "works", version: "1.66.1" },
        {
          closed: false,
          installs: ["npm:playwright@^1.56.0", "chromium"],
          launched: false,
        },
        ["vercel"],
      );
    });
  });

  // Fix: 75133791 (#376)
  it("puts gh on PATH from a source that carries it, for every provider, agent, checkout mode and image", async () => {
    await forEverySession(async (provider, agent, mode) => {
      for (const preinstalled of [false, true]) {
        const image = await onFreshImage(
          { provider, tools: ["sudo", "corepack", ...(preinstalled ? (["gh"] as const) : [])] },
          sessionSetup(provider, agent, mode),
        );
        const context = `${provider}, ${agent}, ${mode.kind}, gh in image: ${preinstalled}`;
        expect(image.error, context).toBeNull();
        expect(image.gh, context).toBe(true);
      }
    });
  }, 60_000);

  const TOOL_STATES = [false, true].flatMap((pnpm) =>
    [false, true].flatMap((corepack) =>
      [false, true].flatMap((corepackNeedsRoot) =>
        [false, true].map((oldNode) => ({ corepack, corepackNeedsRoot, oldNode, pnpm })),
      ),
    ),
  );

  // Fix: 54a0e99c (#1062)
  it.each(SANDBOX_PROVIDER_IDS)(
    "leaves pnpm on PATH on %s images with sudo that have pnpm or Corepack, in every checkout mode and utility setup",
    async (provider) => {
      const setups = {
        ...Object.fromEntries(
          MODES.map((mode) => [mode.kind, sessionSetup(provider, "codex", mode)]),
        ),
        utility: (handle: SandboxHandle) =>
          prepareUtilitySandboxNode(handle, provider, new AbortController().signal),
      };
      for (const [name, setup] of Object.entries(setups)) {
        for (const { corepack, corepackNeedsRoot, oldNode, pnpm } of TOOL_STATES) {
          // Only the E2B bootstrap may meet an old Node; the others pin a Node 22 image.
          if (oldNode && provider !== "e2b") continue;
          const image = await onFreshImage(
            {
              corepackNeedsRoot,
              oldNode,
              provider,
              tools: [
                "sudo",
                ...(corepack ? (["corepack"] as const) : []),
                ...(pnpm ? (["pnpm"] as const) : []),
              ],
            },
            setup,
          );
          const context = JSON.stringify({ corepack, corepackNeedsRoot, name, oldNode, pnpm });
          expect({ error: image.error, pnpm: image.pnpm }, context).toEqual({
            error: null,
            pnpm: pnpm || corepack,
          });
        }
      }
    },
    60_000,
  );
});
