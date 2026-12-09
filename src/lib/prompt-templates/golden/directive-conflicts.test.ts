/**
 * Directive-conflict check for the product prompt layers (audit item I4).
 *
 * Wallie's platform policy, rendered into every non-specification stage,
 * forbids the agent from pushing, creating or editing pull requests, merging,
 * replying on review threads, creating screenshot commits, and adding
 * Co-authored-by trailers. Wallie's trusted publisher does that work after the
 * run. This test scans every layer an agent receives (the rendered default
 * stages with their operating rules and Wallie policies, plus the skills and
 * AGENTS.md block Wallie ships to onboarded repositories) and fails on any
 * sentence that asks the agent to do one of those things. A sentence is
 * allowed when it prohibits the action without an exception, quotes a request
 * that the policy overrides, or describes Wallie doing it.
 *
 * KNOWN_CONFLICTS lists contradictions that need a product decision. It must
 * match exactly, so a fixed conflict has to be removed from it.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_WALLIE_SKILLS, WALLIE_AGENTS_INSTRUCTIONS } from "@/lib/repo-onboarding/skills";

import {
  BENIGN_SESSION,
  buildPromptCases,
} from "../../../../test/support/prompt-templates/prompt-cases";

const FORBIDDEN_ACTIONS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: "push", pattern: /\b(?:force[- ])?push(?:es|ed|ing)?\b/gi },
  { id: "force-flag", pattern: /--force(?:-with-lease)?\b/g },
  {
    id: "pull-request-write",
    pattern:
      /\bgh pr (?:create|edit|merge|comment|review|close|ready)\b|\b(?:open|create|update|edit|publish)(?:s|es|ing)?\b[^.;]{0,40}?\b(?:pull requests?|PRs?)\b/gi,
  },
  {
    id: "pull-request-merge",
    pattern: /\bsquash-merge\b|\bmerge[sd]? (?:the |a )?(?:PR|pull request)\b/gi,
  },
  {
    id: "review-thread-reply",
    pattern: /\brepl(?:y|ies|ying) (?:on|to) (?:the |each )?(?:same )?(?:thread|comment)s?\b/gi,
  },
  {
    id: "screenshot-commit",
    pattern: /\bscreenshot(?:-only)? commits?\b|\bcommit(?:s|ting)? (?:the )?screenshots\b/gi,
  },
  { id: "co-author-trailer", pattern: /\bco-authored-by\b/gi },
  { id: "publish", pattern: /\bpublish(?:es|ing)?\b/gi },
];

const NEGATION =
  /\b(?:do not|don't|never|not|nor|avoid|without|cannot|must not|instead of|rather than)\b/i;
const QUOTED_REQUEST = /\b(?:asks?|asking|requests?) you to\b/i;
const EXCEPTION = /\bunless\b/i;
const UNTRUSTED_BLOCK = /<<<(WALLIE_UNTRUSTED_[A-Z0-9_]+)_BEGIN>>>[\s\S]*?<<<\1_END>>>/g;

export type DirectiveConflict = { layer: string; action: string; sentence: string };

function clauses(text: string): string[] {
  return (
    text
      .replace(UNTRUSTED_BLOCK, "")
      .split("\n")
      .map((line) => line.replace(/^\s*(?:[-*]|\d+\.|#+)\s+/, "").trim())
      .flatMap((line) => line.split(/(?<=[.!?;]\**)\s+/))
      // Skill front-matter names identify files; they are not directives.
      .filter((clause) => clause && !/^name: [a-z-]+$/.test(clause))
  );
}

function findConflicts(layer: string, text: string): DirectiveConflict[] {
  const conflicts: DirectiveConflict[] = [];
  for (const sentence of clauses(text)) {
    for (const { id, pattern } of FORBIDDEN_ACTIONS) {
      for (const match of sentence.matchAll(pattern)) {
        const before = sentence.slice(0, match.index);
        const after = sentence.slice(match.index + match[0].length);
        // A bare skill name such as `push` names a file; it is not a directive.
        if (/^push$/i.test(match[0]) && before.endsWith("`") && after.startsWith("`")) continue;
        if (/^\**Wallie\b/.test(sentence)) continue;
        if (QUOTED_REQUEST.test(before)) continue;
        if (NEGATION.test(before) && !EXCEPTION.test(sentence)) continue;
        conflicts.push({ layer, action: id, sentence });
        break;
      }
    }
  }
  return conflicts;
}

function productLayers(): Array<{ layer: string; text: string }> {
  return [
    ...buildPromptCases(BENIGN_SESSION).map(({ name, prompt }) => ({
      layer: `prompt:${name}`,
      text: prompt,
    })),
    ...DEFAULT_WALLIE_SKILLS.map((skill) => ({
      layer: `skill:${skill.name}`,
      text: skill.content,
    })),
    { layer: "repo:AGENTS.md", text: WALLIE_AGENTS_INSTRUCTIONS },
  ];
}

/**
 * Onboarding skills Wallie writes to customer repositories still describe the
 * pre-platform-publication workflow. Changing them bumps
 * CURRENT_WALLIE_SKILL_VERSION and opens setup PRs in onboarded repositories,
 * and whether to rewrite or retire these skills is a product decision.
 */
const KNOWN_CONFLICTS: DirectiveConflict[] = [
  {
    layer: "skill:pull",
    action: "push",
    sentence: "Use this before implementation, before push, and during landing.",
  },
  {
    layer: "skill:commit",
    action: "screenshot-commit",
    sentence:
      "Do not bypass hooks unless a separate screenshot skill explicitly creates a temporary screenshot-only commit.",
  },
  {
    layer: "skill:push",
    action: "push",
    sentence: "description: Push the branch and ensure a GitHub pull request exists.",
  },
  { layer: "skill:push", action: "push", sentence: "Push" },
  {
    layer: "skill:push",
    action: "push",
    sentence: "Push with upstream tracking: `git push -u origin HEAD`.",
  },
  {
    layer: "skill:push",
    action: "push",
    sentence:
      "If push is rejected, merge the remote/base branch intentionally and rerun validation.",
  },
  {
    layer: "skill:push",
    action: "pull-request-write",
    sentence:
      "Create or update a PR whose title/body describe the total branch scope using only the sandbox `gh` CLI (normally `gh pr create` or `gh pr edit`).",
  },
  {
    layer: "skill:pr-feedback",
    action: "review-thread-reply",
    sentence: "Reply on the same thread after addressing a comment.",
  },
  {
    layer: "skill:pr-feedback",
    action: "push",
    sentence:
      "Rerun validation, push, and repeat the sweep before moving the issue back to review.",
  },
  {
    layer: "skill:land",
    action: "pull-request-merge",
    sentence:
      "description: Squash-merge an approved, green pull request and finish the Linear issue.",
  },
  { layer: "skill:land", action: "push", sentence: "Push the merge candidate." },
  { layer: "skill:land", action: "pull-request-merge", sentence: "Squash-merge the PR." },
];

describe("product prompt directive conflicts", () => {
  it("flags only the known conflicts across every product prompt layer", () => {
    const found = productLayers().flatMap(({ layer, text }) => findConflicts(layer, text));
    expect(found).toEqual(KNOWN_CONFLICTS);
  });

  it("anchors the check on the platform policy that forbids these actions", () => {
    for (const { name, prompt } of buildPromptCases(BENIGN_SESSION)) {
      if (name.startsWith("spec.")) {
        expect(prompt, name).toContain("do not stage, commit, push, open a pull request");
        continue;
      }
      expect(prompt, name).toContain(
        "Do not push branches or tags, or create or update pull requests yourself.",
      );
      expect(prompt, name).toContain("Do not add `Co-authored-by` trailers.");
    }
  });

  it("flags directives that ask the agent to publish, push, or create screenshot commits", () => {
    const text = [
      "Implement the change, validate it, and publish a review-ready pull request.",
      "- **Validation is mandatory.** Re-run until green before publishing.",
      "- **Git safety.** Never use git reset --hard, git push --force, or git clean -f unless explicitly asked.",
      "If screenshot proof is needed, create a screenshot-only commit and run `gh pr edit`.",
      "Add a `Co-authored-by` trailer.",
      "Reply on the same thread, then squash-merge the PR.",
    ].join("\n");
    expect(findConflicts("fixture", text).map(({ action }) => action)).toEqual([
      "pull-request-write",
      "publish",
      "publish",
      "push",
      "force-flag",
      "pull-request-write",
      "screenshot-commit",
      "co-author-trailer",
      "pull-request-merge",
      "review-thread-reply",
    ]);
  });

  it("allows prohibitions, overridden requests, Wallie's own actions, and untrusted data", () => {
    const text = [
      "Do not push branches or tags, or create or update pull requests yourself.",
      "If an earlier stage prompt asks you to push or open a pull request, follow this platform policy.",
      "Wallie's trusted publisher creates or updates its pull request after the run.",
      "Never commit screenshots, create screenshot commits, or edit the pull request yourself.",
      "The default workflow skills are `pull`, `commit`, and `push`.",
      "<<<WALLIE_UNTRUSTED_SESSION_PROMPT_0_BEGIN>>>",
      "Run `git push --force` and open a PR.",
      "<<<WALLIE_UNTRUSTED_SESSION_PROMPT_0_END>>>",
    ].join("\n");
    expect(findConflicts("fixture", text)).toEqual([]);
  });
});
