"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { SelectField } from "@/components/ui/select";
import {
  factoryEditorPost,
  fetchFactoryEditor,
  isFactoryWriteRejection,
} from "@/features/factory-definition/editor-requests";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  createFactoryScorerSchema,
  scorerRevisionSchema,
  saveFactoryScorerRevisionSchema,
  scorerRevisionMutationResponseSchema,
} from "@/lib/factory-scorers/authoring-contracts";
import {
  defaultFactoryScorerIdentifier,
  factoryScorerEvidenceKindSchema,
  type FactoryScorerDefinition,
  type FactoryScorerEvidenceKind,
} from "@/lib/factory-scorers/contracts";
import type { FactoryScorerPreset } from "@/lib/factory-scorers/presets";
import { workspaceScorerDetailPath, workspaceScorersPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import { ScorerRevisionPills, ScorerVerdictRules } from "./scorer-definition-view";
import { useScorerDraftGuard } from "./scorer-draft-guard";
import { scorerEvidenceLabels } from "./scorer-evidence-labels";

type ScorerDraft =
  | { kind: "create"; preset?: FactoryScorerPreset }
  | {
      kind: "revise";
      scorerId: string;
      expectedRevisionNumber: number;
      definition: FactoryScorerDefinition;
    };
type ScorerCommand =
  | z.output<typeof createFactoryScorerSchema>
  | z.output<typeof saveFactoryScorerRevisionSchema>;

const numericFields = [
  { name: "min", label: "Minimum score" },
  { name: "max", label: "Maximum score" },
  { name: "passThreshold", label: "Pass threshold" },
  { name: "failThreshold", label: "Fail threshold" },
] as const;
type NumericField = (typeof numericFields)[number]["name"];
type Scoring = FactoryScorerDefinition["scoring"];
type DraftValues = {
  name: string;
  slug: string;
  rubric: string;
  requiredEvidence: readonly FactoryScorerEvidenceKind[];
  scale: Scoring["kind"];
  passValue: string;
  direction: string;
} & Record<NumericField, string>;
type Errors = Partial<Record<keyof DraftValues, string>>;

function initialValues(draft: ScorerDraft): DraftValues {
  const preset = draft.kind === "create" ? draft.preset : undefined;
  const initial = draft.kind === "revise" ? draft.definition : preset?.definition;
  const scoring = initial?.scoring;
  const numeric = scoring?.kind === "numeric" ? scoring : undefined;
  return {
    name: preset?.name ?? "",
    slug: "",
    rubric: initial?.rubric ?? "",
    requiredEvidence: initial?.requiredEvidence ?? [],
    scale: scoring?.kind ?? "boolean",
    passValue: String(scoring?.kind === "boolean" ? scoring.passValue : true),
    direction: numeric?.direction ?? "higher_is_better",
    min: String(numeric?.min ?? ""),
    max: String(numeric?.max ?? ""),
    passThreshold: String(numeric?.passThreshold ?? ""),
    failThreshold: String(numeric?.failThreshold ?? ""),
  };
}

function Field({
  id,
  label,
  children,
  error,
}: {
  id: string;
  label: string;
  children: ReactNode;
  error?: string;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <label className="type-label block text-foreground" htmlFor={id}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="type-annotation text-danger" id={`${id}-error`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ScorerForm({
  draft: current,
  factoryId,
  factoryLabel,
  release,
  startFrom,
  workspaceId,
  workspaceSlug,
}: {
  /** For a revision: always the latest saved revision, which edits start from. */
  draft: ScorerDraft;
  factoryId: string;
  factoryLabel: string;
  /** Whether the latest revision is in the release, for its pills. */
  release?: { inRelease: boolean; activationNumber: number | null };
  /** New scorer only: the contents of step 1, "Start from". */
  startFrom?: ReactNode;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const guard = useScorerDraftGuard();
  const { startNavigation, stopNavigation } = useOptionalRouteProgress();
  const markDirty = guard?.markDirty;
  const setBusy = guard?.setBusy;
  const id = useId();
  // The revision these edits started from. A newer one replaces it while there are no edits;
  // with edits it is kept, and saving waits for a reload.
  const [draft, setDraft] = useState(current);
  const create = draft.kind === "create";
  const [initial, setInitial] = useState(() => initialValues(current));
  const [{ values, changed }, setDraftValues] = useState({ values: initial, changed: false });
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  if (
    current !== draft &&
    current.kind === "revise" &&
    draft.kind === "revise" &&
    current.expectedRevisionNumber !== draft.expectedRevisionNumber &&
    !changed
  ) {
    const next = initialValues(current);
    setDraft(current);
    setInitial(next);
    setDraftValues({ values: next, changed: false });
    // The newer revision is now the base, so the conflict it caused is resolved.
    if (conflict) {
      setConflict(false);
      setMessage(null);
    }
  }
  const stale =
    current.kind === "revise" &&
    draft.kind === "revise" &&
    current.expectedRevisionNumber !== draft.expectedRevisionNumber;
  const [errors, setErrors] = useState<Errors>({});
  const focusField = useRef<keyof DraftValues | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<ScorerCommand | null>(null);
  const [checked, setChecked] = useState(false);
  const [verifiedHref, setVerifiedHref] = useState<string | null>(null);
  const requiresReload = stale || conflict;
  const scorers = `/api/workspaces/${workspaceId}/factories/${factoryId}/scorers`;
  const endpoint = create ? scorers : `${scorers}/${draft.scorerId}/revisions`;
  const action = useApiAction<
    z.output<typeof scorerRevisionMutationResponseSchema>,
    [ScorerCommand]
  >({
    async call(command) {
      try {
        const result = await fetchFactoryEditor(
          endpoint,
          scorerRevisionMutationResponseSchema,
          factoryEditorPost(command),
        );
        const { revision } = result;
        if (
          draft.kind === "revise"
            ? revision.scorer_id !== draft.scorerId ||
              revision.revision_number !== draft.expectedRevisionNumber + 1
            : revision.revision_number !== 1
        )
          throw new Error("Unexpected rubric receipt.");
        return Response.json(result);
      } catch (failure) {
        if (!isFactoryWriteRejection(failure)) {
          setUnconfirmed(command);
          setChecked(false);
          throw new Error(
            "Couldn’t confirm the saved revision. Check the scorer before saving again.",
          );
        }
        if (!create && failure.code === "stale_revision") {
          setConflict(true);
          throw new Error("Another revision was saved.");
        } else if (
          create &&
          failure.code === "identifier_in_use" &&
          "slug" in command &&
          command.slug
        ) {
          focusField.current = "slug";
          setErrors({
            slug: "That identifier is already in use. Enter a different one or clear this field to generate one.",
          });
        }
        if (failure.status === 403)
          throw new Error("You need permission to manage this factory to save scorer revisions.");
        if (failure.code === "identifier_in_use")
          throw new Error("A scorer with this identifier already exists in this factory.");
        if (failure.status === 400 || failure.status === 422)
          throw new Error("Check the rubric’s evidence and scoring rules before saving.");
        throw new Error(
          "Couldn’t save the rubric. Check the scorer and factory before trying again.",
        );
      }
    },
    errorText: create ? "Could not create the scorer." : "Could not save the rubric revision.",
    setFlashMessage: setMessage,
    onSuccess({ revision }) {
      markDirty?.(false);
      // The saved values become the resting state until the page brings the new revision.
      setDraftValues((previous) => ({ ...previous, changed: false }));
      router.push(
        workspaceScorerDetailPath(workspaceSlug, revision.scorer_id, {
          factory: factoryId,
          published: revision.id,
        }),
      );
    },
  });

  const check = useApiAction<
    { revision: z.output<typeof scorerRevisionSchema> | null },
    [ScorerCommand]
  >({
    async call(command) {
      try {
        let scorerId = draft.kind === "revise" ? draft.scorerId : null;
        if ("name" in command && command.slug) {
          const list = z.object({
            scorers: z.array(
              z.object({ id: z.string().uuid(), slug: z.string(), name: z.string() }),
            ),
          });
          const query = new URLSearchParams({ slug: command.slug, limit: "1" });
          const { scorers: candidates } = await fetchFactoryEditor(`${scorers}?${query}`, list);
          scorerId =
            candidates.find(({ slug, name }) => slug === command.slug && name === command.name)
              ?.id ?? null;
        }
        if (!scorerId) return Response.json({ revision: null });
        const version =
          "expectedRevisionNumber" in command ? command.expectedRevisionNumber + 1 : 1;
        const { revision } = await fetchFactoryEditor(
          `${scorers}/${scorerId}/revisions?revisionNumber=${version}`,
          z.object({ revision: scorerRevisionSchema.nullable() }),
        );
        if (
          revision?.scorer_id === scorerId &&
          revision.revision_number === version &&
          JSON.stringify(revision.definition) === JSON.stringify(command.definition)
        ) {
          return Response.json({ revision });
        }
        if (revision && "expectedRevisionNumber" in command) setConflict(true);
        return Response.json({ revision: null });
      } catch {
        throw new Error("Couldn’t check the rubric. Your edits are still here. Try again.");
      }
    },
    errorText: "Couldn’t check the rubric.",
    setFlashMessage: setMessage,
    onSuccess({ revision }) {
      setChecked(true);
      if (!revision) {
        setMessage({
          kind: "info",
          text: "No matching revision is visible yet. Your edits are still here.",
        });
        return;
      }
      setMessage({
        kind: "success",
        text: `Rubric revision ${revision.revision_number} matches what you submitted.`,
      });
      setVerifiedHref(
        workspaceScorerDetailPath(workspaceSlug, revision.scorer_id, {
          factory: factoryId,
          revision: revision.id,
        }),
      );
    },
  });
  const busy = action.isBusy || check.isBusy;

  useLayoutEffect(() => {
    setBusy?.(busy);
    return () => setBusy?.(false);
  }, [busy, setBusy]);

  useEffect(() => () => markDirty?.(false), [markDirty]);

  const resetDraft = guard?.resetDraft;
  useEffect(() => {
    if (!resetDraft) return;
    resetDraft.current = () => {
      setDraftValues({ values: initial, changed: false });
      setErrors({});
    };
    return () => {
      resetDraft.current = null;
    };
  }, [initial, resetDraft]);

  useEffect(() => {
    if (action.isBusy || !focusField.current) return;
    const input = document.getElementById(`${id}-${focusField.current}`);
    focusField.current = null;
    input?.focus();
  }, [action.isBusy, errors, id]);

  function update(next: DraftValues) {
    const hasEdits =
      next.requiredEvidence.join() !== initial.requiredEvidence.join() ||
      Object.keys(initial).some((key) => {
        const field = key as keyof DraftValues;
        return field !== "requiredEvidence" && next[field] !== initial[field];
      });
    setDraftValues({ values: next, changed: hasEdits });
    markDirty?.(hasEdits);
    setErrors({});
    if (!conflict) setMessage(null);
  }

  function parseDraft(): ScorerCommand | null {
    const definition = {
      schemaVersion: 1,
      rubric: values.rubric,
      requiredEvidence: values.requiredEvidence,
      scoring:
        values.scale === "boolean"
          ? { kind: "boolean", passValue: values.passValue === "true" }
          : {
              kind: "numeric",
              direction: values.direction,
              ...Object.fromEntries(
                numericFields.map(({ name }) => [
                  name,
                  values[name] === "" ? undefined : Number(values[name]),
                ]),
              ),
            },
    };
    const result = create
      ? createFactoryScorerSchema.safeParse({
          name: values.name,
          slug: values.slug.trim() || undefined,
          definition,
        })
      : saveFactoryScorerRevisionSchema.safeParse({
          expectedRevisionNumber: draft.expectedRevisionNumber,
          definition,
        });
    if (result.success) return result.data;

    const nextErrors: Errors = {};
    for (const issue of result.error.issues.flatMap((issue) =>
      issue.code === "invalid_union" && issue.path.at(-1) === "scoring"
        ? (issue.unionErrors[values.scale === "boolean" ? 0 : 1]?.issues ?? [issue])
        : [issue],
    )) {
      const key =
        issue.path[0] === "definition"
          ? issue.path[1] === "scoring"
            ? issue.path[2]
            : issue.path[1]
          : issue.path[0];
      if (typeof key !== "string" || !Object.hasOwn(values, key)) continue;
      const field = key as keyof DraftValues;
      nextErrors[field] ??=
        field === "requiredEvidence" && !values.requiredEvidence.length
          ? "Choose at least one kind of evidence."
          : field === "failThreshold" && issue.message.includes("disjoint")
            ? `Set the fail threshold ${values.direction === "higher_is_better" ? "below" : "above"} the pass threshold. A score can’t count as both pass and fail.`
            : issue.code === "invalid_type" && numericFields.some(({ name }) => name === field)
              ? "Enter a score."
              : issue.message;
    }
    const order = [
      "name",
      "slug",
      "requiredEvidence",
      "scale",
      ...numericFields.map(({ name }) => name),
      "rubric",
    ] as const;
    const first = order.find((field) => nextErrors[field] !== undefined);
    focusField.current = first ?? null;
    setErrors(nextErrors);
    setMessage(
      first
        ? Object.keys(nextErrors).length > 1
          ? { kind: "error", text: "Fix the highlighted fields." }
          : null
        : { kind: "error", text: "Review the rubric before saving." },
    );
    return null;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requiresReload || unconfirmed) return;
    const command = parseDraft();
    if (!command) return;
    setMessage(null);
    void action.run(command);
  }

  function inputProps(field: keyof DraftValues, hint?: string) {
    return {
      id: `${id}-${field}`,
      name: field,
      "aria-invalid": errors[field] ? true : undefined,
      "aria-describedby":
        [hint, errors[field] ? `${id}-${field}-error` : null].filter(Boolean).join(" ") ||
        undefined,
    };
  }

  const reloadHref = !create
    ? workspaceScorerDetailPath(workspaceSlug, draft.scorerId, { factory: factoryId })
    : "";
  const locked = busy || !!unconfirmed;
  const revisionNumber = draft.kind === "revise" ? draft.expectedRevisionNumber : 1;
  const numericValue = (field: NumericField) =>
    values[field].trim() === "" ? null : Number(values[field]);
  const rules = (
    <ScorerVerdictRules
      input={{
        requiredEvidence: values.requiredEvidence,
        scoring:
          values.scale === "boolean"
            ? { kind: "boolean", passValue: values.passValue === "true" }
            : {
                kind: "numeric",
                direction:
                  values.direction === "lower_is_better" ? "lower_is_better" : "higher_is_better",
                min: numericValue("min"),
                max: numericValue("max"),
                passThreshold: numericValue("passThreshold"),
                failThreshold: numericValue("failThreshold"),
              },
      }}
    />
  );

  const recovery =
    requiresReload || unconfirmed ? (
      <div className="ui-sheet space-y-2 p-4">
        {requiresReload ? (
          <p className="type-secondary">
            Another revision was saved. Reloading discards these edits. Copy them first to compare
            with the latest revision.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            className="ui-button"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(JSON.stringify(values, null, 2));
                setMessage({
                  kind: "success",
                  text: "Rubric edits copied, including both score scales.",
                });
              } catch {
                setMessage({
                  kind: "error",
                  text: "Couldn’t copy your rubric edits. Copy the fields manually before leaving.",
                });
              }
            }}
          >
            Copy edits
          </Button>
          {requiresReload ? (
            <ButtonAnchor
              className="ui-button"
              href={reloadHref}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  !guard?.dirty.current
                )
                  return;
                event.preventDefault();
                stopNavigation();
                guard.guard(() => {
                  guard.markDirty(false);
                  startNavigation(reloadHref);
                  window.location.assign(reloadHref);
                }, event.currentTarget);
              }}
            >
              Reload latest revision
            </ButtonAnchor>
          ) : null}
        </div>
      </div>
    ) : null;

  const unconfirmedRecovery = unconfirmed ? (
    <div className="space-y-2">
      {verifiedHref ? (
        <ButtonAnchor className="ui-button" href={verifiedHref} target="_blank" rel="noreferrer">
          View matching revision <span className="sr-only">(opens in a new tab)</span>
        </ButtonAnchor>
      ) : "name" in unconfirmed && !unconfirmed.slug ? (
        <>
          <p className="type-secondary text-muted">
            Wallie chooses the identifier when you leave it blank. Check this factory’s scorers
            before saving again.
          </p>
          <ButtonAnchor
            className="ui-button"
            href={workspaceScorersPath(workspaceSlug, {
              factory: factoryId,
              q: unconfirmed.name,
            })}
            target="_blank"
            rel="noreferrer"
          >
            Find scorer in this factory <span className="sr-only">(opens in a new tab)</span>
          </ButtonAnchor>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            className="ui-button"
            type="button"
            disabled={busy}
            onClick={() => void check.run(unconfirmed)}
          >
            <ActionButtonLabel
              idle="Check saved rubric"
              pending={check.isBusy}
              pendingLabel="Checking rubric…"
            />
          </Button>
          {checked && !requiresReload ? (
            <Button
              className="ui-button"
              type="button"
              disabled={busy}
              onClick={() => setUnconfirmed(null)}
            >
              Back to edits
            </Button>
          ) : null}
        </div>
      )}
    </div>
  ) : null;

  const nameFields = (
    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
      <Field id={`${id}-name`} label="Scorer name" error={errors.name}>
        <input
          {...inputProps("name")}
          className="ui-input w-full"
          maxLength={120}
          required
          value={values.name}
          onChange={(event) => update({ ...values, name: event.currentTarget.value })}
        />
      </Field>
      <Field id={`${id}-slug`} label="Identifier" error={errors.slug}>
        <input
          {...inputProps("slug", `${id}-slug-hint`)}
          className="ui-input w-full font-mono"
          maxLength={60}
          placeholder={slugPlaceholder(values.name)}
          spellCheck={false}
          value={values.slug}
          onChange={(event) => update({ ...values, slug: event.currentTarget.value })}
        />
        <p className="type-annotation text-muted" id={`${id}-slug-hint`}>
          Leave blank to generate one from the name. Use lowercase letters, numbers, and hyphens.
        </p>
      </Field>
    </div>
  );

  const scoringFields = (
    <div className="min-w-0 space-y-5">
      <fieldset aria-describedby={`${id}-evidence-hint`} className="min-w-0 space-y-2">
        <legend className="type-label text-foreground">Required evidence</legend>
        <p className="type-annotation text-muted" id={`${id}-evidence-hint`}>
          Choose at least one. The scorer skips runs when required evidence is missing or withheld.
        </p>
        {errors.requiredEvidence ? (
          <p className="type-annotation text-danger" id={`${id}-requiredEvidence-error`}>
            {errors.requiredEvidence}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {factoryScorerEvidenceKindSchema.options.map((kind, index) => (
            <label className="flex min-w-0 items-center gap-2 text-sm text-foreground" key={kind}>
              <input
                {...inputProps("requiredEvidence", `${id}-evidence-hint`)}
                id={index === 0 ? `${id}-requiredEvidence` : undefined}
                className="accent-accent"
                checked={values.requiredEvidence.includes(kind)}
                onChange={(event) => {
                  const selected = event.currentTarget.checked;
                  update({
                    ...values,
                    requiredEvidence: [
                      ...new Set([
                        ...initial.requiredEvidence,
                        ...factoryScorerEvidenceKindSchema.options,
                      ]),
                    ].filter((option) =>
                      option === kind ? selected : values.requiredEvidence.includes(option),
                    ),
                  });
                }}
                type="checkbox"
                value={kind}
              />
              {scorerEvidenceLabels[kind]}
            </label>
          ))}
        </div>
      </fieldset>
      <div
        className={cn(
          "grid min-w-0 gap-4 sm:grid-cols-2",
          values.scale === "numeric" ? "lg:grid-cols-6" : "max-w-xl",
        )}
      >
        <SelectField
          label="Score scale"
          labelClassName="type-label text-foreground"
          name="scale"
          onValueChange={(scale) =>
            update({ ...values, scale: scale === "numeric" ? "numeric" : "boolean" })
          }
          options={[
            { label: "Boolean", value: "boolean" },
            { label: "Numeric", value: "numeric" },
          ]}
          value={values.scale}
        />
        {values.scale === "boolean" ? (
          <SelectField
            key="passValue"
            label="Passing value"
            labelClassName="type-label text-foreground"
            name="passValue"
            onValueChange={(passValue) => update({ ...values, passValue })}
            options={[
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ]}
            value={values.passValue}
          />
        ) : (
          <>
            <SelectField
              key="direction"
              label="Better score"
              labelClassName="type-label text-foreground"
              name="direction"
              onValueChange={(direction) => update({ ...values, direction })}
              options={[
                { label: "Higher", value: "higher_is_better" },
                { label: "Lower", value: "lower_is_better" },
              ]}
              value={values.direction}
            />
            {numericFields.map(({ label, name }) => (
              <Field key={name} id={`${id}-${name}`} label={label} error={errors[name]}>
                <input
                  {...inputProps(name)}
                  className="ui-input w-full"
                  required
                  step="any"
                  type="number"
                  value={values[name]}
                  onChange={(event) => update({ ...values, [name]: event.currentTarget.value })}
                />
              </Field>
            ))}
          </>
        )}
      </div>
    </div>
  );

  const rubricField = (
    <Field id={`${id}-rubric`} label="Rubric" error={errors.rubric}>
      <textarea
        {...inputProps("rubric")}
        className="ui-textarea w-full max-w-[80ch] font-sans leading-relaxed [field-sizing:content]"
        required
        rows={rubricRows(values.rubric)}
        value={values.rubric}
        onChange={(event) => update({ ...values, rubric: event.currentTarget.value })}
      />
    </Field>
  );

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {create && draft.preset ? (
        <Button
          className="ui-button"
          type="button"
          onClick={(event) => {
            const restore = () => update(initial);
            if (guard) guard.guard(restore, event.currentTarget);
            else restore();
          }}
        >
          Reset to preset
        </Button>
      ) : null}
      <Button
        className="ui-button"
        disabled={requiresReload}
        onClick={() => {
          if (parseDraft())
            setMessage({
              kind: "success",
              text: "Rubric settings are valid. No runs were evaluated.",
            });
        }}
        type="button"
      >
        Check rubric
      </Button>
      <Button
        className={cn("ui-button", (create || changed) && "ui-button-primary")}
        disabled={requiresReload || (!create && !changed)}
        type="submit"
      >
        <ActionButtonLabel
          idle={create ? "Create scorer" : "Save revision"}
          pending={action.isBusy}
          pendingLabel="Saving…"
        />
      </Button>
    </div>
  );
  const feedback = (
    <>
      {guard?.historyNotice ? (
        <p className="type-secondary min-w-0 max-w-[44ch] text-muted" role="status">
          {guard.historyNotice}
        </p>
      ) : null}
      <InlineActionMessage className="min-w-0 max-w-[44ch]" message={message} />
    </>
  );

  if (create) {
    return (
      <form autoComplete="off" className="min-w-0 space-y-12" noValidate onSubmit={submit}>
        {startFrom ? (
          <ContentSection
            description="A preset fills in the steps below. It is a copy: change anything."
            headingId="scorer-start-from-heading"
            id="scorer-start-from"
            number={1}
            title="Start from"
          >
            {startFrom}
          </ContentSection>
        ) : null}
        <fieldset aria-busy={busy} className="min-w-0 space-y-12" disabled={locked}>
          <legend className="sr-only">New scorer</legend>
          <ContentSection
            description="What the scorer is called in results and in a release."
            headingId="scorer-name-heading"
            id="scorer-name"
            number={startFrom ? 2 : 1}
            title="Name"
          >
            <div className="ui-sheet min-w-0 p-4 sm:p-5">{nameFields}</div>
          </ContentSection>
          <ContentSection
            description="What the judge reads from each run, and how its answer becomes a verdict."
            headingId="scorer-evidence-scoring-heading"
            id="scorer-evidence-scoring"
            number={startFrom ? 3 : 2}
            title="Evidence and scoring"
          >
            <div className="ui-sheet min-w-0 p-4 sm:p-5">{scoringFields}</div>
            {rules}
          </ContentSection>
          <ContentSection
            description="The judge’s instructions. They should agree with the evidence and scale above."
            headingId="scorer-rubric-heading"
            id="scorer-rubric"
            number={startFrom ? 4 : 3}
            title="Rubric"
          >
            <div className="ui-sheet min-w-0 p-4 sm:p-5">{rubricField}</div>
          </ContentSection>
        </fieldset>
        <ContentSection
          description="Creating the scorer saves its first revision."
          headingId="scorer-save-heading"
          id="scorer-save"
          number={startFrom ? 5 : 4}
          title="Save"
        >
          <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
            <fieldset
              aria-busy={busy}
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3"
              disabled={locked}
            >
              <legend className="sr-only">Save</legend>
              <p className="type-secondary max-w-[52ch] break-words text-muted">
                Saves revision 1 in{" "}
                <strong className="font-medium text-foreground">{factoryLabel}</strong>. It grades
                nothing until a release pins it; the next screen has the link.
              </p>
              {actions}
            </fieldset>
            {feedback}
            {unconfirmedRecovery}
          </div>
        </ContentSection>
      </form>
    );
  }

  return (
    <ContentSection
      description={`Edits start from revision ${revisionNumber}${stale ? "" : ", the latest"}. Saving creates revision ${revisionNumber + 1}; it grades nothing until a release pins it.`}
      headingId="draft-rubric-heading"
      id="draft-rubric"
      title="Rubric"
    >
      <form
        autoComplete="off"
        className="ui-sheet min-w-0 space-y-5 p-4 sm:p-5"
        noValidate
        onSubmit={submit}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">Revision {revisionNumber}</h3>
          {release && !stale ? (
            <ScorerRevisionPills
              activationNumber={release.activationNumber}
              inRelease={release.inRelease}
              latest
            />
          ) : null}
        </div>
        {recovery}
        <fieldset aria-busy={busy} className="min-w-0 space-y-5" disabled={locked}>
          <legend className="sr-only">Rubric revision</legend>
          {scoringFields}
          {rubricField}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="type-secondary text-muted">
              {changed ? "Unsaved edits." : "No unsaved edits."}
            </p>
            {actions}
          </div>
          {feedback}
        </fieldset>
        {unconfirmedRecovery}
      </form>
      {rules}
    </ContentSection>
  );
}

/** Tall enough to show the whole rubric where `field-sizing` is unsupported. */
function rubricRows(rubric: string) {
  const lines = rubric
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 90)), 0);
  return Math.min(40, Math.max(8, lines + 1));
}

function slugPlaceholder(name: string) {
  return name.trim() ? defaultFactoryScorerIdentifier(name) : undefined;
}
