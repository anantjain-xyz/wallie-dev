import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadSandboxProviderDriver } from "@/lib/sandbox/provider-contract";
import "./sandbox-adapters";

afterEach(() => vi.unstubAllGlobals());

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const until0 = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0);
  return text(end < 0 ? bytes : bytes.subarray(0, end));
};

/** A strict reader for the POSIX tar format, with pax headers for long and non-ASCII names. */
function readTar(archive: Uint8Array) {
  const files: { name: string; size: number; mode: number; content: Uint8Array }[] = [];
  let extended: Record<string, string> = {};
  for (let at = 0; at + 512 <= archive.length; ) {
    const header = archive.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (offset: number, length: number) =>
      until0(header.subarray(offset, offset + length));
    const octal = (offset: number, length: number) => Number.parseInt(field(offset, length), 8);
    const sum = header.reduce(
      (total, byte, index) => total + (index >= 148 && index < 156 ? 0x20 : byte),
      0,
    );
    if (field(257, 5) !== "ustar") throw new Error("not a tar header: no ustar magic");
    if (octal(148, 8) !== sum) throw new Error("not a tar header: wrong checksum");
    const size = octal(124, 12);
    const content = archive.slice(at + 512, at + 512 + size);
    if (field(156, 1) === "x") {
      extended = Object.fromEntries(
        [...text(content).matchAll(/\d+ ([^=]+)=(.*)\n/g)].map((match) => [match[1], match[2]]),
      );
    } else {
      const prefix = field(345, 155);
      const name = extended.path ?? (prefix ? `${prefix}/` : "") + field(0, 100);
      files.push({ content, mode: octal(100, 8), name, size });
      extended = {};
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

describe("Vercel file upload under workerd", () => {
  // Fix: 62dcc2f0 (#603)
  it("sends every file as a tar archive that unpacks to the same name, size, mode and bytes", async () => {
    const session = {
      id: "ses-synthetic",
      cwd: "/vercel/sandbox",
      createdAt: 1,
      memory: 1024,
      region: "iad1",
      requestedAt: 1,
      runtime: "node24",
      status: "running",
      timeout: 120_000,
      updatedAt: 1,
      vcpus: 1,
    };
    const sandbox = {
      createdAt: 1,
      currentSessionId: session.id,
      name: "sandbox-synthetic",
      persistent: false,
      status: "running",
      updatedAt: 1,
    };
    let uploads: Uint8Array[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!url.pathname.endsWith("/fs/write")) {
        return Response.json({ routes: [], sandbox, session });
      }
      const body = new Response(options?.body).body!;
      uploads.push(
        new Uint8Array(
          await new Response(body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
        ),
      );
      return Response.json({});
    });
    const driver = await loadSandboxProviderDriver("vercel");
    const handle = await driver.createUtility(
      {
        onSandboxCreated: async () => {},
        ownerId: "run",
        timeoutMs: 120_000,
        workspaceId: "workspace",
      },
      {
        credentials: { projectId: "prj-test", teamId: "team-test", token: "synthetic-token" },
        provider: "vercel",
        revision: "revision",
      } as never,
    );

    const segment = fc.oneof(
      fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9._ -]{0,20}[A-Za-z0-9_]$/),
      fc.constantFrom("résumé.md", "日本語", "a".repeat(90), "b".repeat(120)),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(segment, { maxLength: 4, minLength: 1 }),
        fc.oneof(
          fc.string({ maxLength: 40, unit: "grapheme" }),
          fc.uint8Array({ maxLength: 1100 }).map((bytes) => Buffer.from(bytes)),
          fc.constantFrom(511, 512, 513).map((size) => Buffer.alloc(size, 7)),
        ),
        fc.constantFrom(0o600, 0o644, 0o755),
        async (segments, data, mode) => {
          uploads = [];
          await handle.writeFile(`/tmp/${segments.join("/")}`, data, { mode });
          expect(uploads).toHaveLength(1);
          const content = new Uint8Array(Buffer.from(data as string));
          expect(readTar(uploads[0])).toEqual([
            { content, mode, name: `tmp/${segments.join("/")}`, size: content.length },
          ]);
        },
      ),
      { numRuns: 60 },
    );
  });
});
