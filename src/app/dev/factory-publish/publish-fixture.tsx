"use client";

import { useState } from "react";

import { CandidateTestPanel } from "@/features/factory-definition/candidate-test-panel";
import { PublishReview } from "@/features/factory-definition/publish-review";
import {
  publishReadiness,
  type PublishReadiness,
} from "@/features/factory-definition/publish-readiness";
import type {
  CandidateSmokeEligibility,
  CandidateSmokeTest,
} from "@/lib/factory-definitions/candidate-smoke-contracts";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

const id = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`;
const createdAt = "2026-12-23T18:07:00Z";
const capabilityReason =
  "A current capability check is required for this repository, sandbox, and agent.";

const source: SerialFactoryDefinition = {
  schemaVersion: 1,
  kind: "serial",
  pipeline: id(2),
  repository: id(3),
  sandboxProvider: "vercel",
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
    maxTurns: 5,
  },
  executionPolicy: null,
  deliveryPolicy: null,
  skills: [],
  tools: [],
  operatingRulesMd: "",
  stages: [
    {
      id: id(4),
      slug: "plan",
      name: "Plan",
      description: "",
      promptTemplateMd: "Plan the session.",
      anyoneCanApprove: true,
      approverMemberIds: [],
    },
  ],
};

const draft: FactoryEditorDocument = {
  id: id(6),
  kind: "draft",
  createdAt,
  digest: "a992b1eb7b9824cb272f0c63c1592d7e6c2a4d2a6c9d330b621f9d5e931f4309",
  sourceDraftId: null,
  source,
  bundle: {
    schemaVersion: 1,
    kind: "serial",
    agent: source.agent,
    sandboxProvider: source.sandboxProvider,
    operatingRulesMd: "",
    pipelineId: source.pipeline,
    repositoryId: source.repository,
    executionPolicyRevisionId: null,
    deliveryPolicyRevisionId: null,
    skillIds: [],
    toolIds: [],
    operatingRuleStageIds: [],
    stages: source.stages.map((stage) => ({ ...stage, previousStageIds: [] })),
  },
};

const receipt = (
  number: number,
  status: CandidateSmokeTest["status"],
  overrides: Partial<CandidateSmokeTest> = {},
): CandidateSmokeTest => ({
  id: id(40 + number),
  target: { kind: "draft", id: draft.id },
  definitionDigest: draft.digest,
  baseActivationNumber: 11,
  policyVersion: 1,
  status,
  createdAt,
  finishedAt: status === "running" ? null : "2026-12-23T18:08:00Z",
  evidence: null,
  error: null,
  ...overrides,
});

const eligibility = (
  overrides: Partial<CandidateSmokeEligibility> = {},
): CandidateSmokeEligibility => ({
  eligible: false,
  reason: "A current passing smoke test is required for the exact factory candidate.",
  activationNumber: 11,
  testId: null,
  canTest: true,
  blocker: "test",
  ...overrides,
});

type Fixture = {
  label: string;
  tests: CandidateSmokeTest[];
  eligibility: CandidateSmokeEligibility;
  sandboxCurrent?: boolean;
  dirty?: boolean;
  historyOpen?: boolean;
};

const blockedReceipt = receipt(1, "blocked", { error: capabilityReason });
const fixtures: Fixture[] = [
  {
    label: "Blocked: no current sandbox check",
    tests: [blockedReceipt],
    eligibility: eligibility({ reason: capabilityReason, canTest: false, blocker: "prerequisite" }),
    sandboxCurrent: false,
  },
  {
    label: "Blocked: unsaved edits",
    tests: [],
    eligibility: eligibility(),
    dirty: true,
  },
  { label: "Needs test", tests: [blockedReceipt], eligibility: eligibility() },
  {
    label: "Testing",
    tests: [receipt(2, "running"), blockedReceipt],
    eligibility: eligibility(),
  },
  {
    label: "Test failed",
    tests: [receipt(3, "failed", { evidence: { reason: "timeout" } }), blockedReceipt],
    eligibility: eligibility(),
    historyOpen: true,
  },
  {
    label: "Ready",
    tests: [receipt(4, "passed"), blockedReceipt],
    eligibility: eligibility({ eligible: true, reason: null, testId: id(44), blocker: null }),
  },
];

function PublishState({ fixture }: { fixture: Fixture }) {
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const eligible = fixture.eligibility.eligible;
  const readiness: PublishReadiness = publishReadiness({
    writeRecovery: false,
    conflict: false,
    dirty: fixture.dirty ?? false,
    busy: false,
    sandboxCurrent: fixture.sandboxCurrent ?? true,
    activationNumber: 11,
    tests: {
      eligible,
      eligibility: fixture.eligibility,
      tests: fixture.tests,
      pending: null,
      loading: false,
      error: null,
    },
  });
  const passingTest = eligible ? fixture.tests[0] : undefined;
  return (
    <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
      <PublishReview
        activationNumber={11}
        changeCount={2}
        draft={draft}
        historyOpen={fixture.historyOpen}
        history={
          <CandidateTestPanel
            actionError={null}
            activationNumber={11}
            allowStart={false}
            controls={false}
            eligibility={fixture.eligibility}
            error={null}
            evidenceError={null}
            evidenceHref={(test) => `/dev/factory-publish?test=${test}`}
            evidenceLoading={false}
            loading={false}
            onCancel={() => undefined}
            onRefresh={() => undefined}
            onSelectTest={setSelectedTestId}
            onStart={() => undefined}
            pending={null}
            purpose="publish"
            selectedTest={fixture.tests.find(({ id }) => id === selectedTestId) ?? null}
            selectedTestId={selectedTestId}
            target={{ kind: "draft", id: draft.id, digest: draft.digest }}
            tests={fixture.tests}
          />
        }
        onPublish={async () => undefined}
        passingTest={passingTest}
        pending={false}
        readiness={readiness}
        test={{
          canStart: fixture.eligibility.canTest !== false && !fixture.dirty,
          pending: null,
          actionError: null,
          onStart: () => undefined,
          onCancel: () => undefined,
          onRefresh: () => undefined,
          onViewEvidence: setSelectedTestId,
        }}
        testHref={passingTest ? `/dev/factory-publish?test=${passingTest.id}` : undefined}
      />
    </div>
  );
}

/** Each Publish state for a saved draft, from fixture data. */
export function PublishFixture() {
  return (
    <>
      {fixtures.map((fixture) => (
        <section className="space-y-2" key={fixture.label}>
          <h2 className="text-xs font-medium tracking-wide text-muted uppercase">
            {fixture.label}
          </h2>
          <PublishState fixture={fixture} />
        </section>
      ))}
    </>
  );
}
