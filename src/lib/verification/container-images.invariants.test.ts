import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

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

describe("runtime container images", () => {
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
