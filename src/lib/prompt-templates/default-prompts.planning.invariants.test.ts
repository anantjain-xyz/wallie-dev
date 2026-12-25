import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";

import { loadDefaultPipelinePrompts } from "./golden/default-pipeline-sql";
import { renderStagePrompt } from "./index";

const UNTRUSTED_BLOCK = /<<<(WALLIE_UNTRUSTED_\w+)_BEGIN>>>[\s\S]*?<<<\1_END>>>/g;
/** An order against changing files, in Wallie's own words. */
const FORBIDS_CHANGES = /\b(?:do not|never) (?:modify|change|edit|write)\b[^.;\n]*\bfiles?\b/i;

describe("default pipeline prompts", () => {
  // Fix: 3ff6f36b (#142)
  it("forbid changing files in every default stage before Build, whatever the session asks for, and not in Build", () => {
    const { operatingRulesMd, stages } = loadDefaultPipelinePrompts();
    const build = stages.find(({ slug }) => slug === "build")!;
    expect(stages.some(({ position }) => position < build.position)).toBe(true);
    const text = fc.oneof(
      fc.string(),
      fc.constantFrom("Implement it now.", "Do not modify files.", "{{session.title}}"),
    );
    fc.assert(
      fc.property(
        text,
        text,
        fc.option(text, { nil: null }),
        fc.integer({ min: 1, max: 9 }),
        (title, request, feedback, attempt) => {
          for (const { position, promptTemplateMd, slug } of stages) {
            const prompt = renderStagePrompt(
              {
                promptTemplateMd: trustedPromptValue("stage.promptTemplate", promptTemplateMd),
                slug: trustedPromptValue("stage.slug", slug),
              },
              {
                operatingRulesMd: trustedPromptValue("pipeline.operatingRules", operatingRulesMd),
                sessionTitle: untrustedPromptValue("session.title", title),
                sessionPrompt: untrustedPromptValue("session.prompt", request),
                repoName: untrustedPromptValue("repo.name", "widgets"),
                repoFullName: untrustedPromptValue("repo.fullName", "acme/widgets"),
                repoDefaultBranch: untrustedPromptValue("repo.defaultBranch", "main"),
                attemptNumber: attempt,
                attemptFeedback:
                  feedback === null ? null : untrustedPromptValue("attempt.feedback", feedback),
                previousStages: {},
              },
            );
            const own = prompt.replace(UNTRUSTED_BLOCK, "");
            if (position <= build.position) {
              expect(FORBIDS_CHANGES.test(own), slug).toBe(position < build.position);
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
