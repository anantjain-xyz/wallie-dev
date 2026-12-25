import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { reachableModules } from "../../../test/support/runtime-modules";

const IMAGE = "public.ecr.aws/amazonlinux/amazonlinux";
/** Dockerfiles that are not deployed runtimes, and why their base may differ. */
const NOT_A_RUNTIME: Record<string, string> = {
  "scripts/benchmark-replay.Dockerfile":
    "Disposable benchmark sandbox image whose operator passes NODE_IMAGE at build time.",
};

type Instruction = { keyword: string; text: string };

/** A Dockerfile's instructions, with continued lines joined and comments dropped. */
function instructions(file: string): Instruction[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/u.test(line))
    .join("\n")
    .replace(/\\\n\s*/gu, " ")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [, keyword = "", text = ""] = /^\s*(\w+)\s+(.*)$/u.exec(line) ?? [];
      return { keyword: keyword.toUpperCase(), text };
    });
}

function problems(file: string) {
  const found: string[] = [];
  const stages = new Map<string, string | undefined>();
  let release: string | undefined;
  for (const { keyword, text } of instructions(file)) {
    if (keyword === "FROM") {
      const [, base = "", name] = /^(\S+)(?:\s+AS\s+(\S+))?$/iu.exec(text) ?? [];
      if (stages.has(base)) {
        release = stages.get(base);
      } else {
        const [image, tag, digest] = base.split(/:|@sha256:/u);
        release = /^(\d+\.\d+\.\d+)\.\d+-minimal$/u.exec(tag ?? "")?.[1];
        if (image !== IMAGE || !release || !/^[a-f0-9]{64}$/u.test(digest ?? "")) {
          found.push(`base is not a digest-pinned minimal Amazon Linux release: ${base}`);
        }
      }
      if (name) stages.set(name, release);
    }
    if (keyword === "COPY" || keyword === "ADD") {
      const source = /--from=(\S+)/u.exec(text)?.[1];
      if (source && !stages.has(source)) found.push(`copies from another image: ${source}`);
    }
    if (keyword !== "RUN") continue;
    for (const command of text.split(/&&|;|\|\|/u).map((part) => part.trim())) {
      if (/\b(?:apt|apt-get|apk|yum|microdnf|rpm)\b/u.test(command)) {
        found.push(`installs outside the pinned snapshot: ${command}`);
      }
      if (!/\bdnf\b.*\b(?:install|upgrade|update)\b/u.test(command)) continue;
      const pinned = /--releasever=(\S+)/u.exec(command)?.[1];
      if (!pinned || pinned !== release) {
        found.push(`dnf release ${pinned ?? "latest"} is not the base release ${release}`);
      }
    }
  }
  return found;
}

/** Whether a build context path survives the Dockerfile's own ignore file: the last match wins. */
function contextFilter(file: string) {
  const rules = readFileSync(`${file}.dockerignore`, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => {
      const pattern = line.replace(/^!/u, "").replace(/[.+^${}()|[\]\\]/gu, "\\$&");
      const source = pattern.replace(/\*\*\/|\*\*|\*/gu, (glob) =>
        glob === "**/" ? "(?:.*/)?" : glob === "**" ? ".*" : "[^/]*",
      );
      return { keep: line.startsWith("!"), matches: new RegExp(`^${source}(?:/|$)`, "u") };
    });
  return (path: string) => rules.findLast(({ matches }) => matches.test(path))?.keep ?? true;
}

type Copy = { source: string; target: string };

/** What each build stage copies from the build context, as repository and image paths. */
function contextCopies(file: string) {
  const stages: Record<string, Copy[]> = {};
  let copies: Copy[] = [];
  for (const { keyword, text } of instructions(file)) {
    if (keyword === "FROM") {
      const [, parent = "", name = ""] = /^(\S+)\s+AS\s+(\S+)$/iu.exec(text) ?? [];
      copies = stages[name] = [...(stages[parent] ?? [])];
    }
    if (keyword !== "COPY" || text.includes("--from=")) continue;
    const paths = text.split(/\s+/u).filter((part) => !part.startsWith("--"));
    const destination = paths.pop()!;
    for (const source of paths) {
      const isDirectory = statSync(source, { throwIfNoEntry: false })?.isDirectory();
      const target =
        destination.endsWith("/") && !isDirectory
          ? join(destination, source.split("/").at(-1)!)
          : destination;
      copies.push({ source, target: join(target) });
    }
  }
  return stages;
}

function repositoryModules(entries: string[]) {
  const root = process.cwd();
  return [
    ...new Set(
      entries.flatMap((entry) =>
        reachableModules(join(root, entry)).map((path) => relative(root, path)),
      ),
    ),
  ];
}

/** Files a stage needs that its own COPY instructions would not put in place. */
function missingFrom(file: string, stage: string, needed: string[]) {
  const copies = contextCopies(file)[stage] ?? [];
  const inContext = contextFilter(file);
  return needed.filter(
    (path) =>
      !inContext(path) ||
      !copies.some(
        ({ source, target }) =>
          source === target && (path === source || path.startsWith(`${source}/`)),
      ),
  );
}

describe("runtime container images", () => {
  it("copy only paths that exist and that the image's own .dockerignore lets into the build context", () => {
    for (const file of ["docker/web.Dockerfile", "docker/worker.Dockerfile"]) {
      const sources = Object.values(contextCopies(file)).flatMap((copies) =>
        copies.map(({ source }) => source),
      );
      expect(sources.length).toBeGreaterThan(5);
      const inContext = contextFilter(file);
      expect(
        sources.filter((path) => !existsSync(path) || !inContext(path)),
        file,
      ).toEqual([]);
    }
  });

  it("ship every repository module that their start command loads before serving", () => {
    // `next build` and `next start` both load the configuration, and only the
    // build reads the TypeScript projects it names.
    const configuration = readFileSync("next.config.ts", "utf8");
    const projects = [...configuration.matchAll(/"(tsconfig[\w.]*\.json)"/gu)].map(
      ([, name]) => name,
    );
    expect(projects).toContain("tsconfig.build.json");
    const nextConfig = repositoryModules(["next.config.ts"]);
    expect(nextConfig.length).toBeGreaterThan(1);
    const web = "docker/web.Dockerfile";
    expect(missingFrom(web, "build", [...nextConfig, ...projects])).toEqual([]);
    expect(missingFrom(web, "web", [...nextConfig, "package.json", "tsconfig.json"])).toEqual([]);

    const worker = "docker/worker.Dockerfile";
    const command = JSON.parse(
      instructions(worker).find(({ keyword }) => keyword === "CMD")!.text,
    ) as string[];
    const entries = command.filter((argument) => /\.(?:mjs|ts)$/u.test(argument));
    expect(entries).toContain("src/worker/index.ts");
    const loaded = repositoryModules([...entries, "scripts/worker-control.mjs"]);
    expect(loaded.length).toBeGreaterThan(100);
    expect(missingFrom(worker, "worker", [...loaded, "package.json", "tsconfig.json"])).toEqual([]);
  });

  // Fix: 2bf5a42d (#492)
  it("every deployed Dockerfile builds only on a digest-pinned minimal Amazon Linux release and installs system packages only from that same release", () => {
    const files = execFileSync("git", ["ls-files", "*Dockerfile*"], { encoding: "utf8" })
      .split("\n")
      .filter((file) => file && !file.endsWith(".dockerignore"));
    const runtimes = files.filter((file) => !(file in NOT_A_RUNTIME));
    expect(files).toEqual(expect.arrayContaining(Object.keys(NOT_A_RUNTIME)));
    expect(runtimes.length).toBeGreaterThan(1);
    expect(Object.fromEntries(runtimes.map((file) => [file, problems(file)]))).toEqual(
      Object.fromEntries(runtimes.map((file) => [file, []])),
    );
  });
});
