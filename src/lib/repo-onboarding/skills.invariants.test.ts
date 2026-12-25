import { describe, expect, it } from "vitest";

import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";
import { renderStagePrompt } from "@/lib/prompt-templates";
import { loadDefaultPipelinePrompts } from "@/lib/prompt-templates/golden/default-pipeline-sql";

import { DEFAULT_WALLIE_SKILLS, WALLIE_AGENTS_INSTRUCTIONS } from "./skills";

/** Every instruction Wallie gives an agent today: repository skills and rendered stage prompts. */
function currentGuidance(): [name: string, text: string][] {
  const defaults = loadDefaultPipelinePrompts();
  return [
    ...DEFAULT_WALLIE_SKILLS.map((skill): [string, string] => [skill.path, skill.content]),
    ["AGENTS.md", WALLIE_AGENTS_INSTRUCTIONS],
    ...defaults.stages.map((stage): [string, string] => [
      `the ${stage.slug} prompt`,
      renderStagePrompt(
        {
          promptTemplateMd: trustedPromptValue("stage.promptTemplate", stage.promptTemplateMd),
          slug: trustedPromptValue("stage.slug", stage.slug),
        },
        {
          operatingRulesMd: trustedPromptValue(
            "pipeline.operatingRules",
            defaults.operatingRulesMd,
          ),
          sessionTitle: untrustedPromptValue("session.title", "Task"),
          sessionPrompt: untrustedPromptValue("session.prompt", "Do the task."),
          repoName: untrustedPromptValue("repo.name", "widgets"),
          repoFullName: untrustedPromptValue("repo.fullName", "acme/widgets"),
          repoDefaultBranch: untrustedPromptValue("repo.defaultBranch", "main"),
          attemptNumber: 1,
          attemptFeedback: null,
          previousStages: {},
        },
      ),
    ]),
  ];
}

const guidance = currentGuidance();
const PROOF = /\b(?:screenshots?|visual proofs?|PNGs?)\b/i;
const COMMITS = /\b(?:commit(?:s|ted)?|push(?:es|ed)?|git (?:add|revert))\b/i;
const FORBIDS = /\b(?:do not|don't|never|must not|out of)\b/i;
/** Wording that takes part of a ban back, such as "out of normal commits". */
const EXCEPTS = /\b(?:unless|except|only (?:to|for|when)|allowed|normal commits)\b/i;

/** Sentences, without the names of the skills themselves (`commit`, `screenshot`). */
const sentences = (text: string) =>
  text
    .replace(/`([a-z-]+)`/g, (quoted, name) =>
      DEFAULT_WALLIE_SKILLS.some((skill) => skill.name === name) ? "a skill" : quoted,
    )
    .split(/\n|(?<=[.!?;])\s+/);

describe("guidance for agents about screenshots", () => {
  // Fix: 72c6039f (#175)
  it("never asks for a screenshot in a commit, and forbids one wherever it asks for a capture", () => {
    expect(guidance.length).toBeGreaterThan(DEFAULT_WALLIE_SKILLS.length + 1);
    const asked = guidance.flatMap(([name, text]) =>
      sentences(text)
        .filter((sentence) => PROOF.test(sentence) && COMMITS.test(sentence))
        .filter((sentence) => !FORBIDS.test(sentence) || EXCEPTS.test(sentence))
        .map((sentence) => `${name}: ${sentence.trim()}`),
    );
    expect(asked).toEqual([]);

    const capturing = guidance.filter(([, text]) =>
      sentences(text).some((line) => /\bcapture\b/i.test(line) && PROOF.test(line)),
    );
    expect(capturing.length).toBeGreaterThan(0);
    const silent = capturing
      .filter(([, text]) => !/\b(?:do not|never) commit screenshots\b/i.test(text))
      .map(([name]) => name);
    expect(silent).toEqual([]);
  });

  // Fix: 0ccfbb82 (#197)
  it("never points to a raw GitHub file as the way to show an image", () => {
    const raw = guidance.flatMap(([name, text]) =>
      sentences(text)
        .filter((sentence) => /githubusercontent\.com|\braw (?:GitHub )?URLs?\b/i.test(sentence))
        .map((sentence) => `${name}: ${sentence.trim()}`),
    );
    expect(raw).toEqual([]);
  });
});

describe("guidance for agents about installing tools", () => {
  it("never installs an npm package into the checkout, which another package manager may own", () => {
    const installs = guidance.flatMap(([name, text]) =>
      [...text.matchAll(/\bnpm (?:install|i|add)\b[^`\n]*/g)].map(([command]) => ({
        name,
        command,
      })),
    );
    expect(installs.length).toBeGreaterThan(0);
    for (const { name, command } of installs)
      expect(command, name).toMatch(/ --prefix \/tmp\/\S+ /);
  });
});
