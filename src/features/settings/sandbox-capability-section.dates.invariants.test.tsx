import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

type Runtime = { locale: string; timeZone: string };
const SERVER: Runtime = { locale: "en-US", timeZone: "UTC" };
const BROWSERS: Runtime[] = [
  { locale: "en-US", timeZone: "America/Los_Angeles" },
  { locale: "en-GB", timeZone: "UTC" },
  { locale: "de-DE", timeZone: "Asia/Kolkata" },
  { locale: "ar-EG", timeZone: "Pacific/Auckland" },
];

const DateTimeFormat = Intl.DateTimeFormat;
const METHODS = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const;
const originals = METHODS.map((method) => Date.prototype[method]);

/** Makes a runtime's own locale and time zone what formatting uses when code names neither. */
function enter({ locale, timeZone }: Runtime) {
  vi.restoreAllMocks();
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
    return new DateTimeFormat(locales ?? locale, { timeZone, ...options });
  } as typeof Intl.DateTimeFormat);
  METHODS.forEach((method, index) =>
    vi.spyOn(Date.prototype, method).mockImplementation(function (
      this: Date,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      return originals[index].call(this, locales ?? locale, { timeZone, ...options });
    }),
  );
}

/** Loads the section inside a runtime, so that formatters made at import belong to it too. */
async function loadIn(runtime: Runtime) {
  enter(runtime);
  vi.resetModules();
  const { SandboxCapabilitySection } =
    await import("@/features/settings/sandbox-capability-section");
  return (checkedAt: string) => {
    enter(runtime);
    return renderToStaticMarkup(
      <SandboxCapabilitySection
        canManage
        initialCheck={{
          capabilities: {},
          checkedAt,
          errorText: null,
          githubRepositoryId: "11111111-1111-4111-8111-111111111111",
          id: "check-1",
          sandboxProvider: "vercel",
          sandboxVercelProjectId: null,
          sandboxVercelTeamId: null,
          status: "success",
        }}
        repositories={[]}
        sandboxConnected
        setFlashMessage={() => {}}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("sandbox capability check time", () => {
  // Fix: ca1607fc (#214)
  it("renders the same first markup for a check on a server and in browsers of other locales and time zones", async () => {
    const onServer = await loadIn(SERVER);
    const inBrowsers: ((checkedAt: string) => string)[] = [];
    for (const browser of BROWSERS) inBrowsers.push(await loadIn(browser));

    fc.assert(
      fc.property(
        fc.date({
          max: new Date("2099-12-31T23:59:59Z"),
          min: new Date("2020-01-01T00:00:00Z"),
          noInvalidDate: true,
        }),
        (checkedAt) => {
          const value = checkedAt.toISOString();
          const server = onServer(value);
          expect(server).toContain(`${checkedAt.getUTCFullYear()}`);
          inBrowsers.forEach((render, index) =>
            expect(render(value), JSON.stringify(BROWSERS[index])).toBe(server),
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});
