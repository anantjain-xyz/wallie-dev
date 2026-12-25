// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ArtifactPanel } from "@/features/sessions/detail/artifact-panel";

const url = vi.hoisted(() => ({ search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/1",
  useSearchParams: () => url.search,
}));
vi.mock("@/components/ui/toast", () => ({ useOptionalToast: () => ({ pushToast: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => void (await new Promise(setImmediate)));

/** How an artifact reaches the panel, and what its body request answers. */
type Kind = "formatted" | "structured" | "markdown" | "unavailable";
const kind = fc.constantFrom<Kind>("formatted", "structured", "markdown", "unavailable");
const summary = (version: number, shape: Kind) => ({
  createdAt: "2026-06-07T10:00:00.000Z",
  id: `artifact-${version}`,
  payload: shape === "structured" ? { body: `Body ${version}` } : `Source ${version}`,
  stageSlug: "plan",
  version,
});

type Panel = {
  body: string | null;
  failed: boolean;
  historical: boolean;
  loading: boolean;
};

/** What the panel shows now, read from the page alone. */
function shown(): Panel {
  const text = screen.getByRole("tabpanel").textContent ?? "";
  const body = text.match(/Body (\d+)/)?.[1];
  return {
    body: body === undefined ? null : `artifact-${body}`,
    failed: text.includes("Artifact service down"),
    historical: screen.queryByText(/· Historical/) !== null,
    loading: text.includes("Loading artifact…"),
  };
}

/** Takes the panel through one artifact after another, each request answered only when asked to. */
async function open(
  kinds: Kind[],
  visit: {
    commit?: (told: Pick<Panel, "body" | "historical">) => void;
    requested?: Visit;
    answered?: Visit;
  },
  historical = false,
) {
  cleanup();
  const kindOf = (version: number) => kinds[version - 1] ?? "markdown";
  let answer = () => {};
  let answered = Promise.resolve();
  url.search = new URLSearchParams(
    historical ? { artifactId: "artifact-0", artifactVersion: "0" } : {},
  );
  window.history.replaceState(null, "", `/w/acme/sessions/1?${url.search}`);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const id = new URL(String(input), "http://localhost").searchParams.get("artifactId");
    await answered;
    const version = Number(id?.replace("artifact-", ""));
    const shape = kindOf(version);
    if (shape === "unavailable")
      return Response.json({ error: "Artifact service down" }, { status: 503 });
    const sanitizedHtml = shape === "structured" ? null : `<p>Body ${version}</p>`;
    return Response.json({ artifact: { ...summary(version, shape), sanitizedHtml } });
  });
  const told: Pick<Panel, "body" | "historical"> = { body: null, historical: false };
  const page = (version: number) => {
    const formatted = kindOf(version) === "formatted";
    return (
      // A profiler reports each commit after the panel's layout effects and before anything later.
      <Profiler id="panel" onRender={() => visit.commit?.({ ...told })}>
        <ArtifactPanel
          currentArtifactId={`artifact-${version}`}
          emptyText="No artifact"
          initialFormattedArtifact={formatted ? <p>Body {version}</p> : null}
          initialFormattedArtifactKey={formatted ? `session:plan:id:artifact-${version}` : null}
          isDrafting={false}
          latestArtifact={summary(version, kindOf(version))}
          loadLatest
          onDisplayedArtifactChange={(artifact) => (told.body = artifact?.id ?? null)}
          onViewingHistoricalChange={(viewing) => (told.historical = viewing)}
          sessionId="session"
          stageSlug="plan"
        />
      </Profiler>
    );
  };
  let view: ReturnType<typeof render> | undefined;
  for (const [index, shape] of kinds.entries()) {
    answered = new Promise((resolve) => (answer = resolve));
    if (view) view.rerender(page(index + 1));
    else view = render(page(index + 1));
    await settle();
    visit.requested?.(shape, `artifact-${index + 1}`);
    answer();
    await settle();
    visit.answered?.(shape, `artifact-${index + 1}`);
  }
}
type Visit = (kind: Kind, id: string) => void;

describe("ArtifactPanel", () => {
  // Fix: c3dc1f27 (#873)
  it("tells the page which artifact is displayed, and whether it is an old one, in the same commit that displays it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(kind, { maxLength: 4, minLength: 1 }),
        fc.boolean(),
        async (kinds, startsOnOldVersion) => {
          // The shape of the bug, always present: a displayed artifact replaced by a later one.
          for (const [shapes, historical] of [
            [kinds, startsOnOldVersion],
            [["formatted", "structured"], false],
            [["formatted"], true],
          ] as const) {
            const commits: { displayed: object; told: object }[] = [];
            await open(
              [...shapes],
              {
                commit: (told) => {
                  const { body, historical: old } = shown();
                  commits.push({ displayed: { body, historical: old }, told });
                },
              },
              historical,
            );
            expect(commits.map(({ told }) => told)).toEqual(
              commits.map(({ displayed }) => displayed),
            );
          }
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: 7580ee7b (#1099)
  it("says a Markdown artifact without its formatted body is loading until that body or an error arrives, and shows every other artifact at once", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(kind, { maxLength: 4 }), async (kinds) => {
        await open([...kinds, "markdown"], {
          answered: (shape, id) => {
            const failed = shape === "unavailable";
            expect(shown()).toMatchObject({ body: failed ? null : id, failed, loading: false });
          },
          requested: (shape, id) => {
            const loading = shape === "markdown" || shape === "unavailable";
            expect(shown()).toMatchObject({ body: loading ? null : id, failed: false, loading });
          },
        });
      }),
      { numRuns: 15 },
    );
  });

  // Fix: 61a49908 (#544)
  it("shows exactly the artifact picked in the version history, also when others share its version or it was opened before", async () => {
    const history = fc.record({
      picks: fc.array(fc.nat({ max: 4 }), { maxLength: 4 }),
      versions: fc.array(fc.constantFrom(1, 2), { maxLength: 3 }),
    });
    await fc.assert(
      fc.asyncProperty(history, async ({ picks, versions }) => {
        cleanup();
        url.search = new URLSearchParams();
        window.history.replaceState(null, "", "/w/acme/sessions/1");
        // The shape of the bug, always present: the current artifact and two older ones share a version.
        const rows = [...versions, 1, 1, 1].map((version, index) => ({
          ...summary(index, "markdown"),
          attempt: index + 1,
          authorLabel: "Agent",
          changesRequested: false,
          version,
        }));
        const current = rows.length - 1;
        vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
          const query = new URL(String(input), "http://localhost").searchParams;
          const id = query.get("artifactId");
          const version = Number(query.get("version"));
          if (!id && !version) return Response.json({ artifacts: rows });
          const index = rows.findIndex((row) => (id ? row.id === id : row.version === version));
          const sanitizedHtml = `<p>Body ${index}</p>`;
          return Response.json({ artifact: { ...rows[index], sanitizedHtml } });
        });
        let told: string | null | undefined;
        render(
          <ArtifactPanel
            currentArtifactId={`artifact-${current}`}
            emptyText="No artifact"
            initialFormattedArtifact={null}
            initialFormattedArtifactKey={null}
            isDrafting={false}
            latestArtifact={rows[current]!}
            loadLatest
            onDisplayedArtifactChange={(artifact) => (told = artifact?.id)}
            sessionId="session"
            stageSlug="plan"
          />,
        );
        await settle();
        const older = [current - 1, current - 2];
        for (const pick of [...picks.map((index) => index % rows.length), ...older, current]) {
          fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
          await settle();
          const list = screen.getByRole("list", { name: "Artifact versions" });
          fireEvent.click(list.querySelectorAll("button")[pick]!);
          await settle();
          const id = `artifact-${pick}`;
          expect(shown()).toMatchObject({ body: id, historical: pick !== current });
          expect(told).toBe(id);
        }
      }),
      { numRuns: 15 },
    );
  });
});
