import { describe, expect, it } from "vitest";

import {
  pipelineVariableHelpItems,
  previousStageArtifactVariable,
} from "@/features/pipeline/editor-primitives";

describe("pipeline editor primitives", () => {
  it("lists concrete prior-stage artifact variables instead of a slug placeholder", () => {
    expect(previousStageArtifactVariable("plan")).toBe("{{artifact.previousStages.plan}}");
    expect(pipelineVariableHelpItems([{ slug: "plan" }, { slug: "build" }])).toEqual([
      "{{session.title}}",
      "{{session.prompt}}",
      "{{attempt.number}}",
      "{{attempt.feedback}}",
      "{{artifact.previousStages.plan}}",
      "{{artifact.previousStages.build}}",
    ]);
    expect(pipelineVariableHelpItems([])).not.toContain("{{artifact.previousStages.<slug>}}");
  });
});
