// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentConfigSection } from "@/features/settings/agent-config-section";

const SAVED = {
  agent_effort: "xhigh",
  agent_model: "gpt-5.5",
  agent_provider: "codex",
  concurrency_limit: 1,
  max_retries: 3,
  stall_timeout_ms: 900_000,
};
const EDITS = [
  { draft: "gpt-5.6", key: "agent_model", label: "Model", value: "gpt-5.6" },
  { draft: "20", key: "stall_timeout_ms", label: "Stall timeout (minutes)", value: 1_200_000 },
  { draft: "4", key: "max_retries", label: "Max retries", value: 4 },
] as const;

/** Every non-empty set of edited fields, saved with no refusal or with one field refused. */
const CASES = Array.from({ length: 2 ** EDITS.length - 1 }, (_, index) =>
  EDITS.filter((_edit, bit) => ((index + 1) >> bit) & 1),
).flatMap((edits) => [null, ...edits.map(({ key }) => key)].map((refused) => ({ edits, refused })));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AgentConfigSection", () => {
  // Fix: a4ca016a (#264)
  it("saves all edited runtime settings, or none when the server refuses one", async () => {
    for (const { edits, refused } of CASES) {
      const stored: Record<string, unknown> = { ...SAVED };
      // Like the route: each request is applied whole or refused whole.
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const { config } = JSON.parse(String(init.body)) as { config: Record<string, unknown> };
        if (refused && refused in config) {
          return Response.json(
            { error: "Invalid.", fieldErrors: { [refused]: "Refused." } },
            { status: 400 },
          );
        }
        Object.assign(stored, config);
        return Response.json({
          entries: Object.entries(config).map(([key, value]) => ({ key, value })),
        });
      });
      const setFlashMessage = vi.fn();
      render(
        <AgentConfigSection
          canManage
          initialAgentConfig={SAVED}
          setFlashMessage={setFlashMessage}
          workspaceId="00000000-0000-4000-8000-000000000001"
          workspaceSlug="northwind"
        />,
      );

      for (const { draft, label } of edits) {
        fireEvent.change(screen.getByLabelText(label), { target: { value: draft } });
      }
      fireEvent.click(screen.getByRole("button", { name: "Save runtime settings" }));
      await waitFor(() => expect(setFlashMessage).toHaveBeenCalled());

      expect(setFlashMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: refused ? "error" : "success" }),
      );
      expect(stored).toEqual(
        refused
          ? SAVED
          : { ...SAVED, ...Object.fromEntries(edits.map(({ key, value }) => [key, value])) },
      );
      cleanup();
    }
  });
});
