import Form from "next/form";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PAGE_HEADER_TITLE_CLASS, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactoryAuthoringFocus } from "@/features/factories/factory-authoring-focus";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { ScorerDraftGuard, ScorerDraftLink } from "@/features/factory-scorers/scorer-draft-guard";
import { scorerEvidenceLabels } from "@/features/factory-scorers/scorer-evidence-labels";
import { scorerFactoryLabel } from "@/features/factory-scorers/scorer-factory-label";
import { ScorerFactorySelector } from "@/features/factory-scorers/scorer-factory-selector";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import {
  loadScorerPageScope,
  readScorerRevisionOwner,
} from "@/features/factory-scorers/scorer-pages-data";
import { evidencePhrase } from "@/features/factory-scorers/scorer-verdict-rules";
import {
  factoryScorerPresetKey,
  factoryScorerPresets,
  readFactoryScorerPreset,
  type FactoryScorerPreset,
} from "@/lib/factory-scorers/presets";
import { searchFactoryScorers } from "@/lib/factory-scorers/service";
import { workspaceScorerDetailPath, workspaceScorersPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export default scopeFactoryIndex(ScorersPage, {
  picker: "guarded",
  resetParams: ["revision", "preset", "q"],
  route: "scorers",
  title: "Scorers",
});

async function ScorersPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{
    factory?: string | string[];
    after?: string | string[];
    revision?: string | string[];
    preset?: string | string[];
    q?: string | string[];
  }>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const scope = await loadScorerPageScope(workspaceSlug, query.factory);
  if (!scope) {
    const factories = await loadActiveWorkspaceFactoryOptions(workspaceSlug);
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader
          actions={
            factories.length ? (
              <ScorerFactorySelector factories={factories} selectedValue="unavailable" />
            ) : undefined
          }
          title="Scorers"
        />
        <section className="ui-sheet space-y-2 p-5">
          <h2 className="type-section-title">Factory unavailable</h2>
          <p className="type-secondary text-muted">
            {factories.length
              ? "Choose another factory from the Factory menu."
              : "No factories are available here. Ask a workspace owner or admin for access."}
          </p>
        </section>
      </PageContainer>
    );
  }

  const { factories, factory, canEdit, supabase, workspaceId } = scope;
  const factoryQuery = { factory: factory.id };
  if (query.revision !== undefined) {
    const revision = uuid.safeParse(query.revision);
    if (!revision.success) notFound();
    const scorerId = await readScorerRevisionOwner(scope, revision.data);
    if (!scorerId) notFound();
    redirect(
      workspaceScorerDetailPath(workspaceSlug, scorerId, {
        ...factoryQuery,
        revision: revision.data,
      }),
    );
  }

  const after = uuid.optional().safeParse(query.after);
  if (!after.success) notFound();
  const preset = canEdit ? readFactoryScorerPreset(query.preset) : undefined;
  const presetKey = preset ? factoryScorerPresetKey(preset) : undefined;
  const search =
    typeof query.q === "string" ? query.q.trim().slice(0, 120).replaceAll("\0", "") : "";
  const libraryQuery = { ...factoryQuery, q: search || undefined };
  const draftQuery = { ...libraryQuery, after: after.data };
  const factoryLabel = scorerFactoryLabel(factory, factories);
  const selector = <ScorerFactorySelector factories={factories} selectedValue={factory.id} />;

  if (canEdit && (preset || query.preset === "blank")) {
    const options = [
      {
        key: "blank",
        name: "Blank",
        description: "Write the rubric and choose the evidence yourself.",
        facts: null,
      },
      ...Object.values(factoryScorerPresets).map((option) => ({
        key: factoryScorerPresetKey(option),
        name: option.name,
        description: option.description,
        facts: presetFacts(option),
      })),
    ];
    const chosen = presetKey ?? "blank";
    const startFrom = (
      <ul
        aria-label="Start from"
        className="ui-sheet min-w-0 divide-y divide-border"
        id="scorer-presets"
      >
        {options.map((option) => {
          const selected = option.key === chosen;
          const OptionLink = selected ? Link : ScorerDraftLink;
          return (
            <li
              className={cn(
                "flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-5",
                selected && "bg-accent-soft/40",
              )}
              key={option.key}
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1.5 size-3.5 shrink-0 rounded-full border",
                    selected ? "border-[4px] border-accent" : "border-border-strong",
                  )}
                />
                <div className="min-w-0 space-y-0.5">
                  <OptionLink
                    aria-current={selected ? "true" : undefined}
                    className="font-medium text-foreground underline-offset-4 hover:text-accent hover:underline"
                    href={`${workspaceScorersPath(workspaceSlug, { ...draftQuery, preset: option.key })}#new-scorer`}
                  >
                    {option.name}
                  </OptionLink>
                  <p className="type-secondary max-w-[65ch] text-muted">{option.description}</p>
                  {option.facts ? (
                    <p className="type-annotation text-muted">{option.facts}</p>
                  ) : null}
                </div>
              </div>
              {selected ? (
                <span className="type-annotation shrink-0 rounded-full bg-accent-soft px-1.5 py-px font-medium text-accent">
                  Selected
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
    return (
      <ScorerDraftGuard>
        <PageContainer className="pt-5 sm:pt-10">
          <PageHeader
            actions={selector}
            actionsRightOnDesktop
            eyebrow={
              <ScorerDraftLink
                back
                className="hover:text-foreground"
                href={`${workspaceScorersPath(workspaceSlug, draftQuery)}#new-scorer`}
              >
                Back to scorers
              </ScorerDraftLink>
            }
            eyebrowAsPlain
            title={
              <h1
                className={`${PAGE_HEADER_TITLE_CLASS} scroll-mt-24`}
                id="new-scorer"
                tabIndex={-1}
              >
                New scorer
              </h1>
            }
            titleAsChild
          />
          <FactoryAuthoringFocus key={presetKey ?? "blank"} target="new-scorer" />
          <ScorerForm
            draft={{ kind: "create", preset }}
            factoryId={factory.id}
            factoryLabel={factoryLabel}
            key={`${factory.id}:${presetKey ?? "blank"}`}
            startFrom={startFrom}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
          />
        </PageContainer>
      </ScorerDraftGuard>
    );
  }

  const { scorers, nextAfterId } = await searchFactoryScorers(supabase, {
    workspaceId,
    factoryId: factory.id,
    afterId: after.data,
    limit: 30,
    search,
  });

  const empty = !scorers.length && !search && !after.data;
  const newScorer = canEdit ? (
    <Link
      className="ui-button ui-button-primary"
      href={`${workspaceScorersPath(workspaceSlug, { ...draftQuery, preset: "blank" })}#new-scorer`}
      id="new-scorer"
    >
      New scorer
    </Link>
  ) : null;

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <>
            {selector}
            {!empty ? newScorer : null}
          </>
        }
        actionsRightOnDesktop
        description={
          canEdit
            ? "Evaluation rubrics that grade run outputs against diffs, artifacts, and validation evidence."
            : factory.status === "archived"
              ? `${factoryLabel} · Read only — archived factory`
              : `${factoryLabel} · Only factory managers can publish`
        }
        title="Scorers"
      />
      {newScorer ? <FactoryAuthoringFocus target="new-scorer" /> : null}
      <div className="space-y-8">
        <section aria-label="Factory scorers" className="ui-sheet divide-y divide-border">
          {!empty && (
            <Form
              action={workspaceScorersPath(workspaceSlug)}
              className="space-y-1.5 px-4 py-4 sm:px-5"
              role="search"
            >
              <input name="factory" type="hidden" value={factory.id} />
              <label className="type-label block" htmlFor="search-scorers">
                Search scorers
              </label>
              <div className="flex max-w-xl flex-wrap items-center gap-2">
                <input
                  autoComplete="off"
                  className="ui-input min-w-0 flex-1 basis-48"
                  defaultValue={search}
                  id="search-scorers"
                  key={search}
                  maxLength={120}
                  name="q"
                  placeholder="Name or identifier…"
                  type="search"
                />
                <button className="ui-button" type="submit">
                  Search
                </button>
                {search ? (
                  <Link
                    className="ui-button"
                    href={workspaceScorersPath(workspaceSlug, factoryQuery)}
                  >
                    Clear search
                  </Link>
                ) : null}
              </div>
            </Form>
          )}
          {scorers.length ? (
            <ul className="divide-y divide-border">
              {scorers.map((scorer) => (
                <li
                  className="grid min-w-0 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] sm:gap-5 sm:px-5"
                  key={scorer.id}
                >
                  <div className="min-w-0">
                    <Link
                      className="font-semibold text-foreground underline underline-offset-4 wrap-anywhere hover:text-accent"
                      href={workspaceScorerDetailPath(workspaceSlug, scorer.id, factoryQuery)}
                    >
                      {scorer.name}
                    </Link>
                    <p className="type-annotation mt-1 font-mono text-muted wrap-anywhere">
                      {scorer.slug}
                    </p>
                  </div>
                  {scorer.requirements ? (
                    <dl className="grid min-w-0 gap-2 border-s border-border ps-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)] sm:gap-4 sm:border-s-0 sm:ps-0">
                      <div className="min-w-0">
                        <dt className="type-annotation text-muted">Required evidence</dt>
                        <dd className="wrap-anywhere">
                          {scorer.requirements.evidence
                            .map((kind) => scorerEvidenceLabels[kind])
                            .join(", ")}
                        </dd>
                      </div>
                      <div>
                        <dt className="type-annotation text-muted">Score scale</dt>
                        <dd>{scorer.requirements.scale === "boolean" ? "Boolean" : "Numeric"}</dd>
                      </div>
                    </dl>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <div className="space-y-3 px-4 py-5 sm:px-5">
              <p className="type-secondary text-muted">
                {after.data
                  ? "No scorers on this page."
                  : search
                    ? "No scorers match this search."
                    : "No scorers in this factory yet."}
              </p>
              {empty ? newScorer : null}
            </div>
          )}
          {after.data || nextAfterId ? (
            <div className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
              {after.data ? (
                <Link
                  className="ui-button"
                  href={workspaceScorersPath(workspaceSlug, libraryQuery)}
                >
                  First page
                </Link>
              ) : null}
              {nextAfterId ? (
                <Link
                  className="ui-button"
                  href={workspaceScorersPath(workspaceSlug, {
                    ...libraryQuery,
                    after: nextAfterId,
                  })}
                >
                  More scorers
                </Link>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </PageContainer>
  );
}

function presetFacts(preset: FactoryScorerPreset) {
  const { requiredEvidence, scoring } = preset.definition;
  return `Reads ${evidencePhrase(requiredEvidence)} · ${scoring.kind === "boolean" ? "Boolean" : "Numeric"}`;
}
