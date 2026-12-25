// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { FactoryLinearStageRoutingControls } from "@/features/settings/factory-linear-stage-routing";
import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { LinearStatusMappingsEditor } from "@/features/settings/linear-routing-editor";
import {
  DEFAULT_FACTORY_LINEAR_STAGE_ROUTING,
  DEFAULT_LINEAR_ROUTING_CONFIG,
} from "@/lib/linear-routing/contracts";

beforeEach(() => void vi.stubGlobal("PointerEvent", MouseEvent));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const secret = {
  createdAt: "2026-12-01T00:00:00.000Z",
  createdByMemberId: null,
  id: "secret",
  key: "LINEAR_API_KEY",
  updatedAt: "2026-12-01T00:00:00.000Z",
  valuePreview: "lin_…1234",
  workspaceId: "workspace",
};
const outcomes = {
  success: (receipt: object) => Response.json(receipt),
  "missing receipt": () => Response.json({}),
  "signed out": () => Response.json({ error: "Unauthorized" }, { status: 401 }),
  refused: () => Response.json({ error: "Linear rejected this key." }, { status: 400 }),
  "server error": () => Response.json({ error: "Failed." }, { status: 500 }),
  "lost connection": () => Promise.reject(new TypeError("Failed to fetch")),
};
type Outcome = keyof typeof outcomes;
const allOutcomes = Object.keys(outcomes) as Outcome[];

/** Answers each endpoint with its outcome; anything not listed fails the test. */
function serve(answers: Record<string, [outcome: Outcome, receipt: object]>) {
  vi.stubGlobal("fetch", async (url: string) => {
    const answer = Object.entries(answers).find(([path]) => url.includes(path));
    if (!answer) throw new Error(`Unexpected request to ${url}`);
    const [outcome, receipt] = answer[1];
    return outcomes[outcome](receipt);
  });
}

const press = async (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

/** Every message on the page, and whether it is in the controls that own the button. */
function messages() {
  const owner = screen.getByTestId("controls");
  return [...document.querySelectorAll('[role="alert"], [role="status"]')]
    .filter((node) => node.textContent)
    .map((node) => ({ inside: owner.contains(node), text: node.textContent }));
}

const oneMessageInside = [{ inside: true, text: expect.stringMatching(/\w/) }];

function renderKeyControls(saved: boolean) {
  render(
    <OverlayProvider>
      <div data-testid="controls">
        <LinearKeyControls
          allowReplace
          canManage
          linearSecret={saved ? secret : null}
          workspaceId="workspace"
        />
      </div>
    </OverlayProvider>,
  );
}

describe("Linear settings feedback", () => {
  // Fix: f8c636b2 (#152)
  it.each(allOutcomes)(
    "appears once inside the key controls when saving or replacing a key ends in: %s",
    async (saving) => {
      for (const saved of [false, true]) {
        for (const testing of saving === "success" ? allOutcomes : (["success"] as const)) {
          serve({
            "/api/secrets": [saving, { secret }],
            "test-connection": [testing, { ok: true }],
          });
          renderKeyControls(saved);
          fireEvent.change(document.querySelector('input[name="linearApiKey"]')!, {
            target: { value: "lin_api_new" },
          });
          await press(saved ? "Replace and test key" : "Save and test key");
          expect(messages()).toEqual(oneMessageInside);
          cleanup();
        }
      }
    },
  );

  // Fix: f8c636b2 (#152)
  it.each(allOutcomes)(
    "appears once inside the key controls when testing the saved key ends in: %s",
    async (testing) => {
      serve({ "test-connection": [testing, { ok: true }] });
      renderKeyControls(true);
      await press("Test key");
      expect(messages()).toEqual(oneMessageInside);
    },
  );

  // Fix: f8c636b2 (#152)
  it.each(allOutcomes)(
    "appears once inside the status mapping form when saving mappings ends in: %s",
    async (saving) => {
      const { statusMappings } = DEFAULT_LINEAR_ROUTING_CONFIG;
      serve({ "/linear-routing": [saving, { statusMappings }] });
      render(
        <OverlayProvider>
          <div data-testid="controls">
            <LinearStatusMappingsEditor
              canManage
              routing={DEFAULT_LINEAR_ROUTING_CONFIG}
              workspaceId="workspace"
            />
          </div>
        </OverlayProvider>,
      );
      await press("Save status mappings");
      expect(messages()).toEqual(oneMessageInside);
    },
  );

  // Fix: f8c636b2 (#152)
  it.each(allOutcomes)(
    "appears once inside the factory stage routing form when saving stages ends in: %s",
    async (saving) => {
      const routing = DEFAULT_FACTORY_LINEAR_STAGE_ROUTING;
      serve({ "/linear-stage-routing": [saving, { routing }] });
      render(
        <OverlayProvider>
          <div data-testid="controls">
            <FactoryLinearStageRoutingControls
              factoryId="factory"
              factoryName="Core"
              view={{
                canManage: true,
                revisionId: null,
                routing,
                stages: [
                  { id: "plan", name: "Plan", slug: "plan" },
                  { id: "build", name: "Build", slug: "build" },
                ],
              }}
              workspaceId="workspace"
            />
          </div>
        </OverlayProvider>,
      );
      // Saving is offered only once a stage has changed.
      fireEvent.click(screen.getByRole("combobox", { name: "Rework stage" }));
      fireEvent.click(screen.getByRole("option", { name: "Plan" }));
      await press("Save stage routing");
      expect(messages()).toEqual(oneMessageInside);
    },
  );
});
