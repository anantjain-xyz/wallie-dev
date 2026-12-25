import Form from "next/form";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { Button, ButtonLink } from "@/components/ui/button";
import { PAGE_HEADER_TITLE_CLASS, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BlockedNote, EmptyState, ListRow, ListSheet } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import { FactoryAuthoringFocus } from "@/features/factories/factory-authoring-focus";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { ScorerDraftGuard, ScorerDraftLink } from "@/features/factory-scorers/scorer-draft-guard";
import { scorerFactoryLabel } from "@/features/factory-scorers/scorer-factory-label";
import { ScorerFactorySelector } from "@/features/factory-scorers/scorer-factory-selector";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import {
  loadScorerPageScope,
  loadScorerReleaseState,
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
import { inReleaseLabel, pinRevisionLabel } from "@/lib/factory-definitions/release-labels";
import {
  workspaceFactoryDefinitionPath,
  workspaceScorerDetailPath,
  workspaceScorersPath,
} from "@/lib/routes";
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
                    className="font-medium text-foreground hover:text-accent"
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
      <ScorerDraftGuard factoryId={factory.id}>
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

  const { scorers, nextAfterId } = after.success
    ? await searchFactoryScorers(supabase, {
        workspaceId,
        factoryId: factory.id,
        afterId: after.data,
        limit: 30,
        search,
      })
    : { scorers: [], nextAfterId: null };
  const release = scorers.length
    ? await loadScorerReleaseState(
        scope,
        scorers.map(({ id }) => id),
      )
    : null;
  const canPin = scope.canBind && factory.status === "active";

  // An invalid page link keeps its recovery message even in an empty factory.
  const paged = !after.success || Boolean(after.data);
  const empty = !scorers.length && !search && !paged;
  const newScorerHref = (presetValue: string) =>
    `${workspaceScorersPath(workspaceSlug, { ...draftQuery, preset: presetValue })}#new-scorer`;
  const newScorer = canEdit ? (
    <ButtonLink
      className={cn("ui-button", empty && "ui-button-primary")}
      href={newScorerHref("blank")}
      id="new-scorer"
    >
      New scorer
    </ButtonLink>
  ) : null;
  const description = `Rubrics that grade a sample of finished runs. A scorer grades nothing until a release pins one of its revisions.${
    canEdit
      ? ""
      : factory.status === "archived"
        ? " · Read only, archived factory"
        : " · Only factory managers can create scorers"
  }`;

  const searchForm = (
    <Form
      action={workspaceScorersPath(workspaceSlug)}
      className="flex flex-wrap items-end gap-2"
      role="search"
    >
      <input name="factory" type="hidden" value={factory.id} />
      <div className="min-w-0 max-w-lg flex-1 basis-52 space-y-1.5">
        <label className="type-label block" htmlFor="search-scorers">
          Search scorers by name or identifier
        </label>
        <input
          autoComplete="off"
          className="ui-input w-full"
          defaultValue={search}
          id="search-scorers"
          key={search}
          maxLength={120}
          name="q"
          type="search"
        />
      </div>
      <Button className="ui-button" type="submit">
        Search
      </Button>
      {search ? (
        <ButtonLink className="ui-button" href={workspaceScorersPath(workspaceSlug, factoryQuery)}>
          Clear search
        </ButtonLink>
      ) : null}
    </Form>
  );
  const paging =
    paged || nextAfterId ? (
      <div className="flex flex-wrap gap-2">
        {paged ? (
          <ButtonLink
            className="ui-button"
            href={workspaceScorersPath(workspaceSlug, libraryQuery)}
          >
            First page
          </ButtonLink>
        ) : null}
        {nextAfterId ? (
          <ButtonLink
            className="ui-button"
            href={workspaceScorersPath(workspaceSlug, { ...libraryQuery, after: nextAfterId })}
          >
            More scorers
          </ButtonLink>
        ) : null}
      </div>
    ) : undefined;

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
        description={description}
        title="Scorers"
      />
      {newScorer ? <FactoryAuthoringFocus target="new-scorer" /> : null}
      {empty ? (
        <section aria-label="Factory scorers">
          <EmptyState
            action={newScorer}
            description="A scorer grades a sample of finished runs against a rubric you write. Create one, pin its revision in a release, then review its results here."
            illustration="blueprint"
            title="No scorers in this factory yet."
          >
            {canEdit ? (
              <section aria-labelledby="scorer-preset-starts">
                <p className="type-label px-4 pt-4 text-muted sm:px-5" id="scorer-preset-starts">
                  Or start from a preset
                </p>
                <ul className="divide-y divide-border">
                  {Object.values(factoryScorerPresets).map((option) => (
                    <ListRow
                      details={[option.description, presetFacts(option)]}
                      key={factoryScorerPresetKey(option)}
                      name={option.name}
                      trailing={
                        <ButtonLink
                          aria-label={`Use preset ${option.name}`}
                          className="ui-button"
                          href={newScorerHref(factoryScorerPresetKey(option))}
                        >
                          Use preset
                        </ButtonLink>
                      }
                    />
                  ))}
                </ul>
              </section>
            ) : null}
          </EmptyState>
        </section>
      ) : (
        <div className="space-y-3">
          {scorers.length && !release ? (
            <BlockedNote
              href={workspaceFactoryDefinitionPath(workspaceSlug, factoryQuery)}
              linkLabel="Open Runtime & Releases"
            >
              Couldn’t read the release, so release status is not shown.
            </BlockedNote>
          ) : null}
          <ListSheet footer={paging} header={searchForm} label="Factory scorers">
            {scorers.length ? (
              scorers.map((scorer) => {
                const pinned = release?.pinned.get(scorer.id) ?? null;
                const latest = scorer.latestRevision;
                // Only a revision newer than the pinned one waits; the two reads can race.
                const waiting =
                  latest && (!pinned || latest.revision_number > pinned.revision_number)
                    ? latest
                    : null;
                return (
                  <ListRow
                    details={[
                      <>
                        <span className="font-mono">{scorer.slug}</span>
                        {scorer.requirements
                          ? ` · Reads ${evidencePhrase(scorer.requirements.evidence)} · ${
                              scorer.requirements.scale === "boolean" ? "Boolean" : "Numeric"
                            }`
                          : null}
                      </>,
                    ]}
                    href={workspaceScorerDetailPath(workspaceSlug, scorer.id, factoryQuery)}
                    key={scorer.id}
                    name={scorer.name}
                    status={
                      release ? (
                        <>
                          <Status
                            compact
                            label={
                              pinned
                                ? `${inReleaseLabel(release.activationNumber)} · Revision ${pinned.revision_number}`
                                : "Not in release"
                            }
                            value={pinned ? "approved" : "not_started"}
                          />
                          {waiting ? (
                            <span className="type-annotation shrink-0 rounded-full bg-accent-soft px-1.5 py-px font-medium text-accent">
                              Revision {waiting.revision_number} not pinned
                            </span>
                          ) : null}
                        </>
                      ) : undefined
                    }
                    trailing={
                      release && waiting && canPin ? (
                        <ButtonLink
                          aria-label={`${pinRevisionLabel(waiting.revision_number, "row")} of ${scorer.name}`}
                          className="ui-button"
                          href={workspaceFactoryDefinitionPath(workspaceSlug, {
                            ...factoryQuery,
                            scorerRevision: waiting.id,
                          })}
                        >
                          {pinRevisionLabel(waiting.revision_number, "row")}
                        </ButtonLink>
                      ) : undefined
                    }
                  />
                );
              })
            ) : (
              <li>
                <EmptyState
                  density="compact"
                  description={
                    !after.success
                      ? "Start again from the first page of scorers."
                      : after.data
                        ? "You’ve reached the end of the scorer list."
                        : "Try a broader search or clear the filters to see every scorer."
                  }
                  illustration={
                    !after.success ? "shield-idle" : after.data ? "page-end" : "search-empty"
                  }
                  surface="embedded"
                  title={
                    !after.success
                      ? "This page link is invalid."
                      : after.data
                        ? "No scorers on this page."
                        : "No scorers match this search."
                  }
                />
              </li>
            )}
          </ListSheet>
        </div>
      )}
    </PageContainer>
  );
}

function presetFacts(preset: FactoryScorerPreset) {
  const { requiredEvidence, scoring } = preset.definition;
  return `Reads ${evidencePhrase(requiredEvidence)} · ${scoring.kind === "boolean" ? "Boolean" : "Numeric"}`;
}
