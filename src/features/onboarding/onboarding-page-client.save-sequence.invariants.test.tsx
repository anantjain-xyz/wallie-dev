// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import PipelineStep from "@/features/onboarding/steps/pipeline-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import type { SessionPipeline } from "@/features/sessions/types";

const step = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: (props: OnboardingStepProps & { step: string }) => {
    step.props = props;
    return props.step === "pipeline" ? <PipelineStep {...props} /> : <p>Editing {props.step}</p>;
  },
}));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pipeline: SessionPipeline = {
  id: "pipeline-1",
  isDefault: true,
  name: "Default",
  operatingRulesMd: "",
  stages: ["Plan", "Build"].map((name, index) => ({
    anyoneCanApprove: true,
    approverMemberIds: [],
    description: `${name} stage`,
    id: `stage-${index}`,
    name,
    pipelineId: "pipeline-1",
    position: index + 1,
    promptTemplateMd: `${name} prompt`,
    slug: name.toLowerCase(),
  })),
};

function openPipelineStep() {
  cleanup();
  render(
    <OverlayProvider>
      <OnboardingPageClient initialData={onboardingData({ pipeline })} />
    </OverlayProvider>,
  );
}
const buttons = (scope: ParentNode, name: RegExp) =>
  [...scope.querySelectorAll("button")].filter(({ textContent }) => name.test(textContent ?? ""));

const failure = fc.constantFrom("refused" as const, "offline" as const);
function fail(how: "offline" | "refused") {
  if (how === "offline") throw new TypeError("Failed to fetch");
  return Response.json({ error: "Try again" }, { status: 500 });
}

describe("saving the pipeline step of setup", () => {
  // Fix: 50b65470 (#929)
  it("writes the pipeline once per edited draft, and a Continue after a failed progress update sends only the progress update", async () => {
    const attempt = fc.record({
      edits: fc.boolean(),
      progress: failure,
      save: fc.oneof({ arbitrary: fc.constant("saved" as const), weight: 3 }, failure),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(attempt, { maxLength: 5, minLength: 2 }), async (attempts) => {
        let now = attempts[0]!;
        let sent: string[] = [];
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          sent.push(`${init.method} ${url.split("/").at(-1)}`);
          if (init.method !== "PUT") return fail(now.progress);
          if (now.save !== "saved") return fail(now.save);
          const body = JSON.parse(String(init.body)) as Pick<SessionPipeline, "stages">;
          return Response.json({
            pipeline: {
              ...pipeline,
              stages: body.stages.map((stage, index) => ({ ...pipeline.stages[index], ...stage })),
            },
          });
        });
        openPipelineStep();
        fireEvent.click(buttons(document, /^Customize stages$/)[0]!);
        let unsaved = false;
        for (const [index, next] of [
          { ...attempts[0]!, edits: true, save: "saved" as const },
          ...attempts,
        ].entries()) {
          now = next;
          sent = [];
          if (now.edits) {
            unsaved = true;
            fireEvent.change(document.getElementById("pipeline-stage-0-prompt")!, {
              target: { value: `Plan it, draft ${index}.` },
            });
          }
          const footer = document.querySelector("[data-onboarding-step-footer]")!;
          await act(async () => void fireEvent.click(buttons(footer, /continue/i)[0]!));
          const written = !unsaved || now.save === "saved";
          expect(sent).toEqual([
            ...(unsaved ? ["PUT pipeline"] : []),
            ...(written ? ["PATCH onboarding"] : []),
          ]);
          if (written) unsaved = false;
        }
      }),
      { numRuns: 15 },
    );
  });

  // Fix: 50b65470 (#929)
  it("never has a setup refresh in flight together with a progress update or another refresh, for every order of requests and answers", async () => {
    const event = fc.oneof(
      { arbitrary: fc.constantFrom("refresh" as const, "complete" as const), weight: 3 },
      { arbitrary: fc.constantFrom("answer" as const, "fail" as const), weight: 2 },
    );
    await fc.assert(
      fc.asyncProperty(fc.array(event, { maxLength: 12, minLength: 1 }), async (events) => {
        const pending: { method: string; settle: (response: Response) => void }[] = [];
        let started = 0;
        let mostInFlight = 0;
        vi.stubGlobal(
          "fetch",
          (_url: string, { method = "GET" }: RequestInit) =>
            new Promise<Response>((settle) => {
              pending.push({ method, settle });
              started += 1;
              mostInFlight = Math.max(mostInFlight, pending.length);
            }),
        );
        openPipelineStep();
        for (const name of ["refresh", "refresh", "complete", ...events, "answer", "refresh"]) {
          const idle = pending.length === 0;
          const before = started;
          await act(async () => {
            const props = step.props as OnboardingStepProps;
            if (name === "refresh") void props.onRefresh("verify:refresh");
            else if (name === "complete") void props.onCompleteStep("pipeline:save");
            else {
              const request = pending.shift();
              request?.settle(
                name === "answer" && request.method === "GET"
                  ? Response.json(onboardingData({ pipeline }))
                  : Response.json({ error: "Try again" }, { status: 500 }),
              );
            }
          });
          // An idle page still sends what it is asked to.
          if (name === "refresh" || name === "complete")
            expect(started - before).toBe(idle ? 1 : 0);
        }
        expect(mostInFlight).toBe(1);
      }),
      { numRuns: 25 },
    );
  });
});
