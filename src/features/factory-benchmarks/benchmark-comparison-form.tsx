"use client";

import { useRouter } from "next/navigation";
import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";

import { SegmentedControl } from "@/components/insights/filter-bar";
import { Legend } from "@/components/insights/legend";
import { SegmentBar } from "@/components/insights/marks";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  benchmarkPublicationTime,
  benchmarkReplayPolicyLabels,
  benchmarkScorerLabel,
} from "@/lib/factory-benchmarks/comparison-labels";
import {
  benchmarkAxisSnapshotSchema,
  freezeBenchmarkAxesRequestSchema,
  type BenchmarkAxisCatalog,
  type BenchmarkAxisRequest,
  type BenchmarkAxisSnapshot,
} from "@/lib/factory-benchmarks/experiment-axes-contracts";
import {
  BENCHMARK_EVALUATION_BUDGET_STEP_USD,
  MAX_BENCHMARK_EVALUATION_BUDGET_USD,
  MAX_BENCHMARK_SCORER_REVISIONS,
} from "@/lib/factory-benchmarks/experiment-evaluation-contracts";
import { workspaceBenchmarkComparisonPath } from "@/lib/routes";

import { plannedTrials, planStartBlocker, plural } from "./benchmark-insights";

type Selection = {
  definitionRevisionId: string;
  modelKey: string;
  harness: string;
  workerRuntime: string;
  profileKey: string;
};

const blankSelection: Selection = {
  definitionRevisionId: "",
  modelKey: "",
  harness: "",
  workerRuntime: "",
  profileKey: "",
};

type Definition = BenchmarkAxisCatalog["definitions"][number];
type Profile = BenchmarkAxisCatalog["profiles"][number];
type ScorerRevision = BenchmarkAxisCatalog["scorerRevisions"][number];
type Option = { value: string; label: string };
type Axis = {
  name: Exclude<keyof Selection, "profileKey">;
  label: string;
  options: Option[];
};

const harnessLabels: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
};

const runtimeLabels: Record<string, string> = { node: "Node.js", workerd: "Cloudflare Workers" };
const comparisonDraftSchema = freezeBenchmarkAxesRequestSchema.omit({ experimentId: true });
const evaluationBudgetFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function scorerRevisionLabel({ scorerName, revisionNumber }: ScorerRevision) {
  return benchmarkScorerLabel(scorerName, revisionNumber);
}

function axisOptions(values: string[], labels: Record<string, string> = {}): Option[] {
  return [...new Set(values)].sort().map((value) => ({ value, label: labels[value] ?? value }));
}

function profileKey(profile: Profile) {
  return `${profile.id}:${profile.toolchainDigest}`;
}

function profileLabel(profile: Profile) {
  return [
    profile.toolchain,
    profile.connectionName ? `Vercel · ${profile.connectionName}` : "Vercel sandbox",
    profile.checkedAt ? `Checked ${benchmarkPublicationTime(profile.checkedAt)}` : null,
    profile.unavailableReason,
  ]
    .filter(Boolean)
    .join(" · ");
}

function resolveSelection(options: BenchmarkAxisCatalog, selection: Selection) {
  const definition = options.definitions.find(({ id }) => id === selection.definitionRevisionId);
  const profiles = options.profiles.filter(
    (profile) =>
      profile.modelKey === selection.modelKey &&
      profile.harness === selection.harness &&
      profile.workerRuntime === selection.workerRuntime &&
      profile.definitionIds.includes(selection.definitionRevisionId),
  );
  const available = profiles.filter(({ unavailableReason }) => unavailableReason === null);
  const profile = definition
    ? available.find((choice) => profileKey(choice) === selection.profileKey)
    : undefined;

  if (!definition && selection.definitionRevisionId) {
    return {
      definition,
      profiles,
      profile,
      reason: "This factory revision is unavailable. Select another revision.",
    };
  }
  if (!definition || !selection.modelKey || !selection.harness || !selection.workerRuntime) {
    return { definition, profiles, profile, reason: null };
  }

  const selected = profiles.find((choice) => profileKey(choice) === selection.profileKey);
  let reason = null;
  if (selection.profileKey && !profile) {
    reason =
      selected?.unavailableReason ??
      "The selected toolchain changed or is unavailable. Select an exact toolchain again.";
  } else if (!profiles.length) {
    reason = `${runtimeLabels[selection.workerRuntime]} has no qualified ${harnessLabels[selection.harness]} toolchain for this model and factory revision.`;
  } else if (!available.length) {
    reason = profiles.flatMap(({ unavailableReason }) => unavailableReason ?? []).join(" ");
  }
  return { definition, profiles, profile, reason };
}

function selectAxes(options: BenchmarkAxisCatalog, selection: Selection) {
  const next = { ...selection, profileKey: "" };
  const available = resolveSelection(options, next).profiles.filter(
    ({ unavailableReason }) => unavailableReason === null,
  );
  return available.length === 1 ? { ...next, profileKey: profileKey(available[0]) } : next;
}

/**
 * Keeps a preferred toolchain when it is qualified for the new selection, so a
 * candidate that changes one axis does not silently change toolchain as well.
 */
function keepToolchain(options: BenchmarkAxisCatalog, selection: Selection, profileKey?: string) {
  if (!profileKey || selection.profileKey === profileKey) return selection;
  const kept = { ...selection, profileKey };
  return resolveSelection(options, kept).profile ? kept : selection;
}

type ChangeAxis = Axis["name"] | "several";

const axisNames: Axis["name"][] = ["modelKey", "harness", "workerRuntime", "definitionRevisionId"];
const axisLabels: Record<Axis["name"], string> = {
  modelKey: "model",
  harness: "harness",
  workerRuntime: "worker runtime",
  definitionRevisionId: "factory revision",
};

/** Opens a collapsed disclosure so the browser can point at the invalid field inside it. */
function revealInvalidField(event: SyntheticEvent<HTMLInputElement>) {
  const details = event.currentTarget.closest("details");
  if (details && !details.open) details.open = true;
}

const changeChoices: { value: ChangeAxis; label: string }[] = [
  { value: "modelKey", label: "Model" },
  { value: "harness", label: "Harness" },
  { value: "workerRuntime", label: "Worker runtime" },
  { value: "definitionRevisionId", label: "Factory revision" },
  { value: "several", label: "Several" },
];

/**
 * The baseline starts as the factory's current revision. When exactly one
 * qualified model, harness and runtime can run that revision, those are filled
 * in too; otherwise the admin picks them.
 */
function initialBaseline(options: BenchmarkAxisCatalog): Selection {
  const current = options.definitions.find(({ isCurrent }) => isCurrent);
  if (!current) return blankSelection;
  const runnable = options.profiles.filter(
    ({ definitionIds, unavailableReason }) =>
      unavailableReason === null && definitionIds.includes(current.id),
  );
  const configurations = new Set(
    runnable.map(({ modelKey, harness, workerRuntime }) =>
      [modelKey, harness, workerRuntime].join("\n"),
    ),
  );
  const [only] = runnable;
  if (configurations.size !== 1 || !only) {
    return { ...blankSelection, definitionRevisionId: current.id };
  }
  return selectAxes(options, {
    definitionRevisionId: current.id,
    modelKey: only.modelKey,
    harness: only.harness,
    workerRuntime: only.workerRuntime,
    profileKey: "",
  });
}

/** In single-axis mode the candidate is the baseline with one axis changed. */
function candidateFrom(
  options: BenchmarkAxisCatalog,
  baseline: Selection,
  candidate: Selection,
  axis: Axis["name"],
) {
  const derived = keepToolchain(
    options,
    selectAxes(options, {
      ...baseline,
      [axis]: candidate[axis] !== baseline[axis] ? candidate[axis] : "",
    }),
    baseline.profileKey,
  );
  // The candidate's own toolchain survives a baseline edit when it still
  // qualifies and adds no change of its own: the harness changed with it, or it
  // matches the baseline's toolchain and sandbox connection.
  const own = keepToolchain(options, derived, candidate.profileKey);
  if (own === derived) return derived;
  const ownProfile = resolveSelection(options, own).profile;
  const baseProfile = resolveSelection(options, baseline).profile;
  const addsNoChange =
    !!ownProfile &&
    (!baseProfile ||
      ((own.harness !== baseline.harness ||
        ownProfile.toolchainDigest === baseProfile.toolchainDigest) &&
        ownProfile.sandboxConnectionRevision === baseProfile.sandboxConnectionRevision));
  return addsNoChange ? own : derived;
}

function Substep({
  children,
  description,
  letter,
  title,
}: {
  children: ReactNode;
  description: string;
  letter: string;
  title: string;
}) {
  return (
    <div className="grid min-w-0 gap-x-7 gap-y-3 px-4 py-4 sm:px-5 md:grid-cols-[200px_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 className="flex items-baseline gap-2 text-sm font-semibold text-foreground">
          <span aria-hidden="true" className="font-mono text-[13px] font-medium text-muted">
            {letter}
          </span>
          {title}
        </h3>
        <p className="mt-1 text-xs leading-[18px] text-muted">{description}</p>
      </div>
      <div className="min-w-0 space-y-3">{children}</div>
    </div>
  );
}

function CandidateFields({
  label,
  axes,
  catalog,
  selection,
  resolved,
  currentRevision,
  onChange,
  preferredProfileKey,
  children,
}: {
  label: string;
  axes: Axis[];
  catalog: BenchmarkAxisCatalog;
  selection: Selection;
  resolved: ReturnType<typeof resolveSelection>;
  currentRevision?: Definition;
  onChange: (selection: Selection) => void;
  /** The toolchain to keep when an axis changes and it is still qualified. */
  preferredProfileKey?: string;
  children?: ReactNode;
}) {
  const statusId = useId();
  const { profiles, profile, reason } = resolved;
  const missing = axes.filter(({ name }) => !selection[name]);
  // A single-axis candidate shows one field and inherits the rest from the
  // baseline, so blanks it does not show can only be filled on the baseline.
  const inheritedMissing = axisNames.filter(
    (name) => !selection[name] && !axes.some((axis) => axis.name === name),
  );
  return (
    <fieldset aria-describedby={statusId} className="min-w-0 space-y-3">
      <legend className="sr-only">{label}</legend>
      {children}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {axes.map(({ label: axisLabel, name, options }) => (
          <SelectField
            aria-required
            className="min-w-0 space-y-1"
            emptyOption={{ label: `Select ${axisLabel.toLowerCase()}`, value: "" }}
            key={name}
            label={axisLabel}
            labelClassName="type-label"
            onValueChange={(value) => {
              if (value === selection[name]) return;
              onChange(
                keepToolchain(
                  catalog,
                  selectAxes(catalog, { ...selection, [name]: value }),
                  preferredProfileKey,
                ),
              );
            }}
            options={options}
            required
            fallbackLabel={
              name === "definitionRevisionId" ? "Selected revision unavailable" : undefined
            }
            value={selection[name]}
            wrap
          />
        ))}
        {profiles.length > 1 || (!profile && profiles.length > 0) ? (
          <SelectField
            aria-required
            className="min-w-0 space-y-1"
            emptyOption={{ label: "Select a toolchain", value: "" }}
            label="Toolchain"
            labelClassName="type-label"
            onValueChange={(value) => {
              if (value === selection.profileKey) return;
              onChange({ ...selection, profileKey: value });
            }}
            options={profiles.map((choice) => ({
              disabled: choice.unavailableReason !== null,
              label: profileLabel(choice),
              value: profileKey(choice),
            }))}
            value={profile ? selection.profileKey : ""}
            wrap
          />
        ) : null}
      </div>
      {currentRevision && currentRevision.id !== selection.definitionRevisionId ? (
        <Button
          className="ui-button"
          onClick={() =>
            onChange(
              selectAxes(catalog, { ...selection, definitionRevisionId: currentRevision.id }),
            )
          }
          type="button"
        >
          Use current revision
        </Button>
      ) : null}
      <p
        aria-live="polite"
        className={`type-secondary [overflow-wrap:anywhere] ${reason ? "text-danger" : "text-muted"}`}
        id={statusId}
      >
        {reason ??
          (profile
            ? `Capability check passed · ${profileLabel(profile)}`
            : profiles.length
              ? "Select a toolchain to continue."
              : missing.length === 0 && inheritedMissing.length
                ? `Complete the baseline first: choose its ${inheritedMissing
                    .map((name) => axisLabels[name])
                    .join(", ")}.`
                : missing.length === 1
                  ? `Choose the ${missing[0]!.label.toLowerCase()} to check compatibility.`
                  : "Choose the four axes to check compatibility.")}
      </p>
    </fieldset>
  );
}

function ScoringFields({
  revisions,
  selected,
  onSelect,
}: {
  revisions: ScorerRevision[];
  selected: ReadonlySet<string>;
  onSelect: (id: string, selected: boolean) => void;
}) {
  const budgetHintId = useId();
  const limitReached = selected.size === MAX_BENCHMARK_SCORER_REVISIONS;
  if (!revisions.length) {
    return (
      <p className="type-secondary text-warning">
        This factory has no saved scorer revisions. Without a scorer there is no pass rate and no
        recommendation.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0 space-y-1">
        <legend className="type-label">Scorers</legend>
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {revisions.map((scorer) => (
            <label className="flex items-start gap-2 py-1" key={scorer.id}>
              <input
                checked={selected.has(scorer.id)}
                className="mt-1 shrink-0 accent-accent"
                disabled={limitReached && !selected.has(scorer.id)}
                onChange={(event) => onSelect(scorer.id, event.target.checked)}
                type="checkbox"
              />
              <span className="type-secondary min-w-0 [overflow-wrap:anywhere]">
                {scorerRevisionLabel(scorer)}
              </span>
            </label>
          ))}
        </div>
        {limitReached ? (
          <p className="type-secondary text-muted" role="status">
            {MAX_BENCHMARK_SCORER_REVISIONS} scorer revisions selected.
          </p>
        ) : null}
        {selected.size === 0 ? (
          <p className="type-secondary text-warning">
            No scorer selected. Without one there is no pass rate and no recommendation.
          </p>
        ) : null}
      </fieldset>
      {selected.size ? (
        <div className="space-y-1">
          <label className="block min-w-0 space-y-1 sm:max-w-xs">
            <span className="type-label">Scoring budget (USD)</span>
            <input
              aria-describedby={budgetHintId}
              className="ui-input"
              max={MAX_BENCHMARK_EVALUATION_BUDGET_USD}
              min={0}
              name="evaluationBudgetUsd"
              required
              step={BENCHMARK_EVALUATION_BUDGET_STEP_USD}
              type="number"
            />
          </label>
          <p className="type-secondary text-muted" id={budgetHintId}>
            Covers judge calls only. A zero budget prevents judge calls.
          </p>
        </div>
      ) : null}
    </div>
  );
}

export function BenchmarkComparisonForm({
  workspaceId,
  workspaceSlug,
  factoryId,
  suiteId,
  suiteRevisionId,
  suiteRevisionNumber,
  taskCount,
  replayableTaskCount,
  options,
  cancelHref,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factoryId: string;
  suiteId: string;
  suiteRevisionId: string;
  suiteRevisionNumber: number;
  taskCount: number;
  /** Tasks in the revision marked replayable; only these produce trials that run. */
  replayableTaskCount: number;
  options: BenchmarkAxisCatalog;
  cancelHref?: string;
}) {
  const router = useRouter();
  const policyHelpId = useId();
  const [baseline, setBaseline] = useState(() => initialBaseline(options));
  const [changeAxis, setChangeAxis] = useState<ChangeAxis>(() =>
    options.definitions.length > 1 ? "definitionRevisionId" : "modelKey",
  );
  const [candidate, setCandidate] = useState(() =>
    changeAxis === "several"
      ? blankSelection
      : candidateFrom(options, baseline, blankSelection, changeAxis),
  );
  const [policyRevisionId, setPolicyRevisionId] = useState(() =>
    options.policies.length === 1 ? options.policies[0]!.id : "",
  );
  const [repetitions, setRepetitions] = useState("3");
  const [selectedScorers, setSelectedScorers] = useState(() => new Set<string>());
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [receipt, setReceipt] = useState<
    (BenchmarkAxisSnapshot & { startBlocker: string | null }) | null
  >(null);
  // What the submitted plan pinned, to tell on success whether it can be started.
  const submitted = useRef<{ policyRevisionId: string; workerRuntimes: string[] } | null>(null);
  const lastRequest = useRef<{ key: string; experimentId: string } | null>(null);
  const comparisonHref = (experimentId: string) =>
    workspaceBenchmarkComparisonPath(workspaceSlug, suiteId, experimentId, {
      factory: factoryId,
    });
  const action = useApiAction<unknown, [BenchmarkAxisRequest]>({
    call: (command) =>
      fetch(`/api/workspaces/${workspaceId}/factories/${factoryId}/benchmarks/experiment-axes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    errorText: "Could not save the comparison plan.",
    setFlashMessage: setMessage,
    onSuccess: (payload) => {
      const saved = benchmarkAxisSnapshotSchema.parse(payload);
      // Saving never starts trials, so the receipt links on to the comparison page instead
      // of navigating away: the admin can still adjust the form and save another plan.
      setReceipt({
        ...saved,
        startBlocker: planStartBlocker({
          policyProfile: options.policies.find(({ id }) => id === saved.policyRevisionId)?.profile,
          workerRuntimes:
            submitted.current?.policyRevisionId === saved.policyRevisionId
              ? submitted.current.workerRuntimes
              : [],
        }),
      });
      // The plan is now in the suite's comparison history; re-read it so Results
      // and the verdict agree with the receipt. Client state, the receipt included, stays.
      router.refresh();
    },
  });

  const baselineResult = resolveSelection(options, baseline);
  const candidateResult = resolveSelection(options, candidate);
  const policyAvailable = options.policies.some(({ id }) => id === policyRevisionId);
  const unavailableScorers = [...selectedScorers].filter(
    (selected) => !options.scorerRevisions.some(({ id }) => id === selected),
  );
  const current = options.definitions.find(({ isCurrent }) => isCurrent);
  const currentBaseline =
    current &&
    resolveSelection(options, {
      ...baseline,
      definitionRevisionId: current.id,
      profileKey: "",
    }).profiles.some(({ unavailableReason }) => unavailableReason === null)
      ? current
      : undefined;
  const sameConfiguration =
    !!baselineResult.profile &&
    baselineResult.profile.id === candidateResult.profile?.id &&
    baselineResult.profile.workerRuntime === candidateResult.profile?.workerRuntime &&
    baseline.definitionRevisionId === candidate.definitionRevisionId;
  const axes: Axis[] = [
    {
      name: "modelKey",
      label: "Model",
      options: axisOptions(options.profiles.map(({ modelKey }) => modelKey)),
    },
    {
      name: "harness",
      label: "Harness",
      options: axisOptions(Object.keys(harnessLabels), harnessLabels),
    },
    {
      name: "workerRuntime",
      label: "Worker runtime",
      options: axisOptions(Object.keys(runtimeLabels), runtimeLabels),
    },
    {
      name: "definitionRevisionId",
      label: "Factory revision",
      options: options.definitions.map(({ id, label, isCurrent }) => ({
        value: id,
        label: isCurrent ? `Current · ${label}` : label,
      })),
    },
  ];
  // A different toolchain under the same harness is a change of its own: the
  // harness axis is the only one that implies a toolchain change.
  const toolchainChanged =
    !!baselineResult.profile &&
    !!candidateResult.profile &&
    baseline.harness === candidate.harness &&
    baselineResult.profile.toolchainDigest !== candidateResult.profile.toolchainDigest;
  const comparesMultipleAxes =
    !!baselineResult.profile &&
    !!candidateResult.profile &&
    axes.filter(({ name }) => baseline[name] !== candidate[name]).length +
      Number(toolchainChanged) >
      1;
  const needsSeveral = changeAxis !== "several" && comparesMultipleAxes;
  // Starting trials requires every candidate to pin one sandbox connection, so a
  // pair split across connections could be saved but never run.
  const splitConnection =
    !!baselineResult.profile &&
    !!candidateResult.profile &&
    baselineResult.profile.sandboxConnectionRevision !==
      candidateResult.profile.sandboxConnectionRevision;
  // In single-axis mode the named axis must be the change; a toolchain switch on
  // its own is not one of the axes the admin chose.
  const selectedAxis =
    changeAxis === "several" ? undefined : axes.find(({ name }) => name === changeAxis);
  const axisUnchanged =
    !!selectedAxis &&
    !!baselineResult.profile &&
    !!candidateResult.profile &&
    !sameConfiguration &&
    baseline[selectedAxis.name] === candidate[selectedAxis.name];
  const planned = plannedTrials({
    repetitions: Number(repetitions),
    replayableTasks: replayableTaskCount,
    tasks: taskCount,
  });

  const canFreeze =
    !!(baselineResult.profile && candidateResult.profile && policyAvailable && taskCount > 0) &&
    unavailableScorers.length === 0 &&
    !sameConfiguration &&
    !axisUnchanged &&
    !needsSeveral &&
    !splitConnection &&
    !receipt;

  function selectScorer(id: string, checked: boolean) {
    setSelectedScorers((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function changeBaseline(next: Selection) {
    clearFormFeedback();
    setBaseline(next);
    if (changeAxis !== "several") {
      setCandidate((value) => candidateFrom(options, next, value, changeAxis));
    }
  }

  function changeWhatChanges(value: string) {
    const next = changeChoices.find((choice) => choice.value === value)?.value;
    if (!next || next === changeAxis) return;
    clearFormFeedback();
    setChangeAxis(next);
    if (next !== "several") setCandidate((value) => candidateFrom(options, baseline, value, next));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canFreeze || !baselineResult.profile || !candidateResult.profile) return;
    const fields = new FormData(event.currentTarget);
    const budget = fields.get("evaluationBudgetUsd");
    const parsed = comparisonDraftSchema.safeParse({
      suiteRevisionId,
      policyRevisionId,
      candidates: [
        {
          definitionRevisionId: baseline.definitionRevisionId,
          qualificationId: baselineResult.profile.id,
          workerRuntime: baselineResult.profile.workerRuntime,
          expectedToolchainDigest: baselineResult.profile.toolchainDigest,
        },
        {
          definitionRevisionId: candidate.definitionRevisionId,
          qualificationId: candidateResult.profile.id,
          workerRuntime: candidateResult.profile.workerRuntime,
          expectedToolchainDigest: candidateResult.profile.toolchainDigest,
        },
      ],
      repetitions: Number(fields.get("repetitions")),
      seed: Number(fields.get("seed")),
      timeoutMs: Number(fields.get("timeoutSeconds")) * 1_000,
      ...(selectedScorers.size
        ? {
            evaluation: {
              scorerRevisionIds: [...selectedScorers],
              budgetLimitUsd: typeof budget === "string" && budget.trim() ? Number(budget) : null,
            },
          }
        : {}),
    });
    if (!parsed.success) {
      setMessage({ kind: "error", text: "Check the comparison settings and try again." });
      return;
    }
    const key = JSON.stringify(parsed.data);
    if (lastRequest.current?.key !== key) {
      lastRequest.current = { key, experimentId: crypto.randomUUID() };
    }
    setMessage(null);
    submitted.current = {
      policyRevisionId: parsed.data.policyRevisionId,
      workerRuntimes: parsed.data.candidates.map(({ workerRuntime }) => workerRuntime),
    };
    void action.run({ experimentId: lastRequest.current.experimentId, ...parsed.data });
  }

  function clearFormFeedback() {
    setMessage(null);
    setReceipt(null);
  }

  const candidateAxes =
    changeAxis === "several" ? axes : axes.filter(({ name }) => name === changeAxis);
  return (
    <form
      aria-label="Benchmark comparison"
      className="ui-sheet"
      onChange={clearFormFeedback}
      onSubmit={submit}
    >
      <fieldset
        aria-busy={action.isBusy}
        className="min-w-0 divide-y divide-border"
        disabled={action.isBusy}
      >
        <legend className="sr-only">Comparison options</legend>
        {!options.definitions.length || !options.profiles.length ? (
          <p className="type-secondary px-4 py-3 text-muted sm:px-5">
            A saved factory revision and a qualified execution profile are required.
          </p>
        ) : null}
        <Substep
          description="What the candidate is measured against. Starts as the factory’s current revision."
          letter="a"
          title="Baseline"
        >
          <CandidateFields
            label="Baseline"
            axes={axes}
            catalog={options}
            selection={baseline}
            resolved={baselineResult}
            currentRevision={currentBaseline}
            onChange={changeBaseline}
          />
        </Substep>
        <Substep
          description="Change one thing so the result has one explanation. Everything else stays the same as the baseline."
          letter="b"
          title="Candidate"
        >
          <CandidateFields
            label="Candidate"
            axes={candidateAxes}
            catalog={options}
            selection={candidate}
            resolved={candidateResult}
            preferredProfileKey={changeAxis === "several" ? undefined : baseline.profileKey}
            onChange={(next) => {
              clearFormFeedback();
              setCandidate(next);
            }}
          >
            <div className="space-y-1">
              <p aria-hidden="true" className="type-label">
                What changes
              </p>
              <SegmentedControl
                disabled={action.isBusy}
                items={changeChoices}
                label="What changes"
                onValueChange={changeWhatChanges}
                value={changeAxis}
              />
            </div>
          </CandidateFields>
          {needsSeveral ? (
            <p aria-live="polite" className="type-secondary text-danger">
              This candidate also runs a different toolchain
              {candidateResult.profile ? ` (${candidateResult.profile.toolchain})` : ""}. Choose
              Several to compare both changes.
            </p>
          ) : comparesMultipleAxes ? (
            <p aria-live="polite" className="type-secondary text-muted">
              This pair changes several axes. Results describe the combined configuration change.
            </p>
          ) : null}
          {sameConfiguration ? (
            <p aria-live="polite" className="type-secondary text-danger">
              Choose a different configuration for the candidate.
            </p>
          ) : splitConnection ? (
            <p aria-live="polite" className="type-secondary text-danger">
              The baseline and candidate use different sandbox connections, so their trials could
              not start together. Choose toolchains checked on the same connection.
            </p>
          ) : axisUnchanged && selectedAxis ? (
            <p aria-live="polite" className="type-secondary text-danger">
              The candidate uses the baseline’s {selectedAxis.label.toLowerCase()}. Choose a
              different one, or choose Several to compare another change.
            </p>
          ) : null}
        </Substep>
        <Substep
          description="Scorers decide pass or fail. Without one there is no pass rate and no recommendation."
          letter="c"
          title="Scoring and size"
        >
          <ScoringFields
            revisions={options.scorerRevisions}
            selected={selectedScorers}
            onSelect={selectScorer}
          />
          {unavailableScorers.length ? (
            <div className="space-y-2">
              <p className="type-secondary text-danger" role="status">
                One or more selected scorer revisions are unavailable. No replacement has been
                selected.
              </p>
              <Button
                className="ui-button"
                onClick={() => {
                  clearFormFeedback();
                  setSelectedScorers(
                    (scorers) =>
                      new Set([...scorers].filter((id) => !unavailableScorers.includes(id))),
                  );
                }}
                type="button"
              >
                Remove unavailable scorer selections
              </Button>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1">
              <span className="type-label">Repetitions</span>
              <input
                className="ui-input"
                max={100}
                min={1}
                name="repetitions"
                onChange={(event) => setRepetitions(event.currentTarget.value)}
                required
                type="number"
                value={repetitions}
              />
              <span className="type-secondary block text-muted">
                More repetitions steady the pass rate.
              </span>
            </label>
            <div className="min-w-0 space-y-1">
              <SelectField
                aria-describedby={policyHelpId}
                aria-required
                aria-invalid={policyRevisionId && !policyAvailable ? true : undefined}
                className="space-y-1"
                emptyOption={{
                  label: options.policies.length
                    ? "Select a replay policy"
                    : "No saved replay policies",
                  value: "",
                }}
                label="Replay policy revision"
                labelClassName="type-label"
                onValueChange={(value) => {
                  if (value === policyRevisionId) return;
                  clearFormFeedback();
                  setPolicyRevisionId(value);
                }}
                options={options.policies.map(({ id, profile, revisionNumber }) => ({
                  label: `Revision ${revisionNumber} · ${benchmarkReplayPolicyLabels[profile]}`,
                  value: id,
                }))}
                required
                fallbackLabel="Selected policy unavailable"
                value={policyRevisionId}
                wrap
              />
              <p
                className={`type-secondary ${policyRevisionId && !policyAvailable ? "text-danger" : "text-muted"}`}
                id={policyHelpId}
              >
                {policyRevisionId && !policyAvailable
                  ? "The selected replay policy revision is unavailable. Select a policy revision again."
                  : "Controls which tools execution can use."}
              </p>
            </div>
          </div>
          <details className="group">
            <summary className="type-label w-fit cursor-pointer text-muted underline underline-offset-4 hover:text-foreground">
              Advanced settings
            </summary>
            <div className="grid gap-3 pt-3 sm:grid-cols-2">
              <label className="block min-w-0 space-y-1">
                <span className="type-label">Seed</span>
                <input
                  className="ui-input"
                  defaultValue={0}
                  min={0}
                  max={2147483647}
                  name="seed"
                  onInvalid={revealInvalidField}
                  required
                  type="number"
                />
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="type-label">Timeout per trial (seconds)</span>
                <input
                  className="ui-input"
                  defaultValue={120}
                  min={1}
                  max={1800}
                  name="timeoutSeconds"
                  onInvalid={revealInvalidField}
                  required
                  type="number"
                />
              </label>
            </div>
          </details>
        </Substep>
        <Substep
          description="What the plan holds. Saving it starts nothing."
          letter="d"
          title="Review and save"
        >
          <p className="type-label">
            Suite revision {suiteRevisionNumber} · {plural(taskCount, "task")},{" "}
            {replayableTaskCount} replayable
          </p>
          {taskCount === 0 ? (
            <p className="type-secondary text-muted">
              An empty suite can be saved, but needs at least one frozen task to compare
              configurations.
            </p>
          ) : planned ? (
            <div className="space-y-2">
              <SegmentBar
                label="Planned trials"
                segments={[
                  { color: 1, label: "eligible", value: planned.eligible },
                  { color: "muted", label: "left out", value: planned.leftOut },
                ]}
                size="tall"
              />
              <Legend
                items={[
                  { color: 1, label: "Eligible", shape: "dot", value: planned.eligible },
                  { color: "muted", label: "Left out", shape: "dot", value: planned.leftOut },
                ]}
              />
              <p className="type-secondary text-muted">
                {plural(replayableTaskCount, "replayable task")} × 2 configurations ×{" "}
                {plural(Number(repetitions), "repetition")}.
                {planned.leftOut
                  ? ` The ${plural(taskCount - replayableTaskCount, "task")} that can’t be replayed or were not checked account for the ${planned.leftOut} left out.`
                  : ""}
              </p>
            </div>
          ) : (
            <p className="type-secondary text-muted">
              Enter between 1 and 100 repetitions to see how many trials are eligible.
            </p>
          )}
          <p className="type-secondary rounded-content bg-control-muted px-3.5 py-2.5 text-muted">
            Saving freezes this plan. Nothing runs, and nothing is spent, until its trials are
            started on the comparison page.
          </p>
          <InlineActionMessage message={message} />
          {message?.kind === "error" ? (
            <Button className="ui-button" type="button" onClick={() => router.refresh()}>
              Refresh comparison choices
            </Button>
          ) : null}
          {receipt ? (
            <div
              className="space-y-1 rounded-content border border-success/20 bg-success-soft px-3 py-2 [overflow-wrap:anywhere]"
              role="status"
            >
              <p className="type-label text-success">Plan saved. Nothing is running yet.</p>
              <p className="type-secondary">
                {plural(receipt.eligibleTrialCount, "trial")}{" "}
                {receipt.eligibleTrialCount > 0 && !receipt.startBlocker ? "will run" : "eligible"}{" "}
                · {receipt.ineligibleTrialCount} left out
              </p>
              {receipt.evaluation ? (
                <div className="type-secondary space-y-1 pt-1">
                  <p>
                    Scoring budget{" "}
                    {evaluationBudgetFormat.format(receipt.evaluation.budgetLimitUsd)}
                  </p>
                  <ul aria-label="Scorers in this plan" className="list-disc pl-4">
                    {receipt.evaluation.scorerRevisionIds.map((id) => {
                      const scorer = options.scorerRevisions.find((revision) => revision.id === id);
                      return (
                        <li key={id}>
                          {scorer ? scorerRevisionLabel(scorer) : "Scorer revision unavailable"}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {receipt.eligibleTrialCount > 0 && !receipt.startBlocker ? (
                <ButtonLink
                  className="ui-button ui-button-primary mt-2 w-fit"
                  href={comparisonHref(receipt.experimentId)}
                >
                  Start trials
                </ButtonLink>
              ) : (
                <>
                  <p className="type-secondary text-muted">
                    {receipt.eligibleTrialCount > 0
                      ? receipt.startBlocker
                      : "Every trial was left out, so this plan has nothing to run."}
                  </p>
                  <ButtonLink
                    className="ui-button mt-2 w-fit"
                    href={comparisonHref(receipt.experimentId)}
                  >
                    Open the comparison
                  </ButtonLink>
                </>
              )}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button className="ui-button ui-button-primary" disabled={!canFreeze} type="submit">
              <ActionButtonLabel idle="Save plan" pending={action.isBusy} pendingLabel="Saving…" />
            </Button>
            {cancelHref ? (
              action.isBusy ? (
                // Leaving mid-save would lose the receipt and its Start trials link.
                <Button className="ui-button" disabled type="button">
                  Cancel
                </Button>
              ) : (
                <ButtonLink className="ui-button" href={cancelHref} scroll={false}>
                  Cancel
                </ButtonLink>
              )
            ) : null}
          </div>
        </Substep>
      </fieldset>
    </form>
  );
}
