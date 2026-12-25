import fc from "fast-check";
import type { NextConfig } from "next";
import { hasRemoteMatch } from "next/dist/shared/lib/match-remote-pattern";
import { afterEach, describe, expect, it, vi } from "vitest";

const avatarRoots = [
  "/storage/v1/object/public/workspace-avatars/",
  "/storage/v1/object/public/profile-avatars/",
];
const loopbackHosts = ["localhost", "127.0.0.1"];

async function loadImageConfig(supabaseUrl: string): Promise<NonNullable<NextConfig["images"]>> {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
  vi.resetModules();
  const { default: nextConfig } = await import("../../../next.config");
  return nextConfig.images ?? {};
}

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const host = fc.oneof(
  { weight: 3, arbitrary: label.map((project) => `${project}.supabase.co`) },
  { weight: 1, arbitrary: label.map((name) => `storage.${name}.example`) },
  { weight: 2, arbitrary: fc.constantFrom(...loopbackHosts) },
);
const origin = fc
  .tuple(fc.constantFrom("https", "http"), host, fc.constantFrom("", ":54321", ":8443"))
  .map(([protocol, hostname, port]) => `${protocol}://${hostname}${port}`);

/** Settings that are not one plain origin; none of them may open the optimizer. */
const malformedOrigin = fc
  .tuple(
    label,
    fc.constantFrom<(name: string) => string>(
      () => "",
      (name) => name,
      () => "https://**.supabase.co",
      () => "https://*.supabase.co",
      (name) => `ftp://${name}.supabase.co`,
      (name) => `https://user:pass@${name}.supabase.co`,
      (name) => `https://${name}.supabase.co/base`,
      (name) => `https://${name}.supabase.co/?a=1`,
      (name) => `https://${name}.supabase.co/#a`,
    ),
  )
  .map(([name, build]) => build(name));

const objectPath = fc
  .array(fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,9}$/), { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join("/"));
const imagePath = fc
  .tuple(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom(...avatarRoots) },
      {
        weight: 2,
        arbitrary: fc.constantFrom(
          "/storage/v1/object/public/session-attachments/",
          "/storage/v1/object/public/workspace-avatars-other/",
          "/storage/v1/object/public/workspace-avatars/../other/",
          "/storage/v1/object/sign/profile-avatars/",
          "/",
        ),
      },
      {
        weight: 1,
        arbitrary: label.map((bucket) => `/storage/v1/object/public/${bucket}/`),
      },
    ),
    objectPath,
    fc.constantFrom("", "", "", "?download=1"),
  )
  .map((parts) => parts.join(""));

describe("image optimizer source boundary", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // Fix: a4d955cc (#466)
  it("optimizes a remote image exactly when it is a query-free object of the two avatar buckets on the configured origin", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          { weight: 4, arbitrary: origin.map((value) => ({ plain: true, value })) },
          { weight: 1, arbitrary: malformedOrigin.map((value) => ({ plain: false, value })) },
        ),
        fc.array(fc.tuple(fc.option(origin, { freq: 2 }), imagePath), {
          minLength: 10,
          maxLength: 20,
        }),
        async (configured, images) => {
          const config = await loadImageConfig(configured.value);
          for (const [otherOrigin, path] of images) {
            const base = otherOrigin ?? (configured.plain ? configured.value : "https://a.test");
            const url = new URL(base + path);
            const allowed =
              configured.plain &&
              url.origin === new URL(configured.value).origin &&
              url.search === "" &&
              avatarRoots.some((root) => url.pathname.startsWith(root));
            expect(
              hasRemoteMatch(config.domains ?? [], config.remotePatterns ?? [], url),
              `${configured.value} -> ${url.href}`,
            ).toBe(allowed);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: a4d955cc (#466). Next.js does not check redirect targets against remotePatterns.
  it("never follows a redirect and reaches local addresses only for a configured loopback origin", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(origin, malformedOrigin), async (configured) => {
        const config = await loadImageConfig(configured);
        const loopback = loopbackHosts.some((name) =>
          new RegExp(`^https?://${name}(:\\d+)?$`).test(configured),
        );
        expect(config.maximumRedirects, configured).toBe(0);
        expect(config.dangerouslyAllowLocalIP ?? false, configured).toBe(loopback);
      }),
      { numRuns: 60 },
    );
  });
});
