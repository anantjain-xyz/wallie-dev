import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";

import { renderStagePrompt } from "./index";

const HEADING = "## Wallie-controlled Git publication policy";
const TEMPLATE_END = "Last line of the customized template.";

describe("a stage prompt", () => {
  // Fix: 43b4c232 (#352)
  it("states the Git publication policy after the template, however the template was customized", () => {
    const line = fc.oneof(
      fc.string({ maxLength: 30 }).filter((text) => !/[{}]/.test(text)),
      fc.constantFrom(
        "{{session.title}}",
        "{{session.prompt}}",
        "{{#if attempt.feedback}}{{attempt.feedback}}{{/if}}",
        HEADING,
        "Open the pull request with your connected GitHub app.",
      ),
    );
    fc.assert(
      fc.property(
        fc.array(line, { maxLength: 5 }),
        fc.stringMatching(/^[a-z][a-z-]{0,9}$/),
        fc.option(fc.string({ maxLength: 30 }), { nil: null }),
        fc.integer({ max: 4, min: 1 }),
        (template, slug, feedback, attemptNumber) => {
          const prompt = renderStagePrompt(
            {
              promptTemplateMd: trustedPromptValue(
                "stage.promptTemplate",
                [...template, TEMPLATE_END].join("\n"),
              ),
              slug: trustedPromptValue("stage.slug", slug),
            },
            {
              attemptFeedback:
                feedback === null ? null : untrustedPromptValue("attempt.feedback", feedback),
              attemptNumber,
              sessionPrompt: untrustedPromptValue("session.prompt", "Do the thing"),
              sessionTitle: untrustedPromptValue("session.title", "My session"),
            },
          );
          const [, afterTemplate] = prompt.split(TEMPLATE_END);
          expect(afterTemplate).toContain(HEADING);
          expect(afterTemplate).toContain("Co-authored-by");
        },
      ),
    );
  });
});
