"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTransition } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";

import { analyticsEnvironmentControl } from "./analytics-filter-model";
import {
  analyticsCoreFields,
  analyticsEvidenceFields,
  analyticsFieldsHref,
  applyAnalyticsFields,
} from "./analytics-navigation";
import type { AnalyticsFilterErrors, AnalyticsQuery } from "./analytics-query";
import { dimensionLabels } from "./analytics-view-shared";

export function AnalyticsReportingFilters({
  action,
  factoryId,
  query,
  environments,
  scorerFields,
  errors,
  dates,
}: {
  action: string;
  factoryId: string;
  query: AnalyticsQuery;
  environments?: string[] | null;
  scorerFields: Record<string, string | undefined>;
  errors?: AnalyticsFilterErrors;
  dates?: { from: string; to: string };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const core = analyticsCoreFields(factoryId, query);
  const evidence = analyticsEvidenceFields(query.evidence);
  const environment = query.environment ?? "";
  const defaultCompare = query.comparison ? "previous" : "off";
  const fieldsHref = (changes: Parameters<typeof applyAnalyticsFields>[0]) =>
    analyticsFieldsHref(action, applyAnalyticsFields(changes, core, evidence, scorerFields));
  const environmentControl = analyticsEnvironmentControl(environments ?? null, environment);
  const missingEnvironment = environmentControl.missing;
  // A rejected environment keeps the control, so the error has something to fix.
  const showEnvironment = environmentControl.visible || Boolean(errors?.environment);
  const clearEnvironment = analyticsFieldsHref(action, {
    ...applyAnalyticsFields({ environment: undefined }, core, evidence, scorerFields),
    ...dates,
  });
  return (
    <section
      aria-label="Reporting filters"
      className="scroll-mt-4"
      id="analytics-filters"
      tabIndex={-1}
    >
      <form
        action={action}
        aria-busy={pending}
        className="ui-sheet space-y-3 p-4 sm:p-5"
        id="overview-filters"
        tabIndex={-1}
        method="get"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const changes = Object.fromEntries(
            ["from", "to", "compare", "dimension", "environment"].map((name) => [
              name,
              form.get(name)?.toString() || undefined,
            ]),
          );
          // A URL without `compare` has no comparison; keep it omitted unless
          // the user changed the Compare control.
          if (query.compare === undefined && changes.compare === defaultCompare)
            changes.compare = undefined;
          const href = fieldsHref(changes);
          startTransition(() => router.push(href, { scroll: false }));
        }}
      >
        <div className="flex flex-wrap items-end gap-4">
          {Object.entries({
            factory: factoryId,
            routingCanary: query.routingCanaryId,
            routingAlert: query.routingAlertId,
            scorerRevision: scorerFields.scorerRevision,
            cohort: scorerFields.cohort,
          }).map(([name, value]) =>
            value ? <input key={name} name={name} type="hidden" value={value} /> : null,
          )}
          <label className="type-label flex min-w-0 flex-col gap-1.5">
            First day (UTC)
            <input
              aria-describedby={errors?.range ? "analytics-range-error" : undefined}
              aria-invalid={Boolean(errors?.range)}
              autoComplete="off"
              className="ui-input"
              defaultValue={dates?.from ?? core.from}
              key={dates?.from ?? core.from}
              name="from"
              required
              type="date"
            />
          </label>
          <label className="type-label flex min-w-0 flex-col gap-1.5">
            End date (UTC, not included)
            <input
              aria-describedby={errors?.range ? "analytics-range-error" : undefined}
              aria-invalid={Boolean(errors?.range)}
              autoComplete="off"
              className="ui-input"
              defaultValue={dates?.to ?? core.to}
              key={dates?.to ?? core.to}
              name="to"
              required
              type="date"
            />
          </label>
          <SelectField
            aria-describedby={errors?.dimension ? "analytics-dimension-error" : undefined}
            aria-invalid={errors?.dimension ? true : undefined}
            className="min-w-44 max-w-full"
            defaultValue={query.dimension}
            key={query.dimension}
            label="Break down merged PRs by"
            labelClassName="type-label"
            name="dimension"
            options={Object.entries(dimensionLabels).map(([value, label]) => ({ label, value }))}
          />
          {showEnvironment ? (
            <SelectField
              aria-describedby={
                errors?.environment
                  ? "analytics-environment-error"
                  : missingEnvironment
                    ? "analytics-environment-missing"
                    : undefined
              }
              aria-invalid={errors?.environment ? true : undefined}
              className="min-w-44 max-w-full"
              defaultValue={environment}
              emptyOption={{ label: "All", value: "" }}
              key={environment}
              label="Deploy environment"
              labelClassName="type-label"
              name="environment"
              options={environmentControl.options}
              wrap
            />
          ) : null}
          <SelectField
            aria-describedby={errors?.compare ? "analytics-compare-error" : undefined}
            aria-invalid={errors?.compare ? true : undefined}
            className="min-w-44 max-w-full"
            defaultValue={defaultCompare}
            key={String(Boolean(query.comparison))}
            label="Compare"
            labelClassName="type-label"
            name="compare"
            options={[
              { label: "Previous period", value: "previous" },
              { label: "Off", value: "off" },
            ]}
          />
          <Button className="ui-button" disabled={pending} type="submit">
            <ActionButtonLabel
              idle="Apply filters"
              pending={pending}
              pendingLabel="Applying filters…"
            />
          </Button>
        </div>
        {missingEnvironment && (
          <p className="type-secondary text-muted" id="analytics-environment-missing">
            The saved environment <code className="break-all">{environment}</code> has no recorded
            deployments for this factory.{" "}
            <a className="text-accent underline underline-offset-4" href={clearEnvironment}>
              Clear environment
            </a>
          </p>
        )}
        {showEnvironment && !environments && (
          <p className="type-secondary text-muted">
            Could not load deployment environments.{" "}
            <button
              // The 44px touch target overhangs the line instead of growing it.
              className="cursor-pointer rounded-content max-md:-my-3 pointer-coarse:-my-3 text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
              disabled={pending}
              onClick={() => startTransition(() => router.refresh())}
              type="button"
            >
              Try again
            </button>
          </p>
        )}
        {errors && (
          <div className="type-secondary space-y-1" role="alert">
            {errors.range && <p id="analytics-range-error">{errors.range}</p>}
            {errors.compare && <p id="analytics-compare-error">{errors.compare}</p>}
            {errors.dimension && <p id="analytics-dimension-error">{errors.dimension}</p>}
            {errors.environment && <p id="analytics-environment-error">{errors.environment}</p>}
            {errors.other && <p>{errors.other}</p>}
            <Link
              className="text-accent underline underline-offset-4"
              href={analyticsFieldsHref(action, { factory: factoryId })}
              prefetch={false}
            >
              Reset reporting filters
            </Link>
          </div>
        )}
      </form>
    </section>
  );
}
