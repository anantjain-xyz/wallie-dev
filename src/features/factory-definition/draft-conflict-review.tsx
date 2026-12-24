"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import {
  planDraftReview,
  resolveDraftReview,
  type DraftInput,
  type DraftReviewValue,
} from "@/features/factory-definition/draft-review";

type Choices = Record<string, "mine" | "latest">;

const outcomes = {
  conflict: "Changed in both versions. Choose which to keep.",
  mine: "Your edit will be applied.",
  latest: "The latest edit will be kept.",
  same: "Both versions already match.",
};

function showValue(value: unknown) {
  if (value === "" || value === undefined || value === null) return "Not set";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

export function DraftConflictReview({
  busy,
  input,
  latest,
  onApply,
  onDiscard,
  original,
  pipelineName,
}: {
  busy: boolean;
  input: DraftInput;
  latest: DraftReviewValue | undefined;
  onApply: (value: DraftReviewValue) => void;
  onDiscard: () => void;
  original: DraftReviewValue;
  pipelineName?: string;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [review, setReview] = useState<{
    input: DraftInput;
    latest: DraftReviewValue;
    pipelineName: string | undefined;
    choices: Choices;
  }>();
  const plan = useMemo(
    () => latest && planDraftReview(original, input, latest, pipelineName),
    [original, input, latest, pipelineName],
  );
  const choices =
    review?.input === input && review.latest === latest && review.pipelineName === pipelineName
      ? review.choices
      : {};
  const ready =
    plan?.ok && plan.changes.every(({ kind, label }) => kind !== "conflict" || choices[label]);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section
      aria-labelledby={id}
      className="space-y-4 rounded-content border border-warning/20 bg-warning-soft p-4 sm:p-5"
      id="draft-conflict"
    >
      <div className="space-y-1">
        <h2
          className="type-section-title scroll-mt-8 text-foreground"
          id={id}
          ref={heading}
          tabIndex={-1}
        >
          Review draft changes
        </h2>
        <p className="type-secondary text-foreground">
          The saved draft or release changed. Your unsaved edits are still here. Applying reviewed
          edits updates this editor only. Save separately when you’re ready.
        </p>
      </div>
      {!latest ? (
        <p className="type-secondary text-foreground">
          There’s no editable definition to apply these edits to. Keep your source or discard it to
          load the current state.
        </p>
      ) : plan?.ok ? (
        plan.changes.length ? (
          <ul className="divide-y divide-border rounded-content border border-border bg-sheet">
            {plan.changes.map(({ fields, kind, label }, index) => {
              const comparison = (
                <MetadataList className="mt-1 items-start">
                  {(
                    [
                      ["Latest", "latest"],
                      ["Mine", "mine"],
                    ] as const
                  ).map(([heading, version]) => (
                    <MetadataItem
                      className="grid-cols-1 gap-y-1 border-0"
                      key={version}
                      label={heading}
                      value={fields.map((field) => (
                        <div className="mb-1" key={field.label}>
                          {field.label !== label ? (
                            <p className="text-muted">{field.label}</p>
                          ) : null}
                          <pre className="whitespace-pre-wrap">{showValue(field[version])}</pre>
                        </div>
                      ))}
                    />
                  ))}
                </MetadataList>
              );
              return (
                <li className="min-w-0 px-3 py-2" key={label}>
                  {kind === "conflict" ? (
                    <fieldset disabled={busy}>
                      <legend className="text-sm font-semibold">{label}</legend>
                      <p className="type-annotation text-muted">{outcomes[kind]}</p>
                      {comparison}
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {(["latest", "mine"] as const).map((choice) => (
                          <label className="flex min-h-8 items-center gap-2 text-sm" key={choice}>
                            <input
                              checked={choices[label] === choice}
                              name={`${id}-choice-${index}`}
                              onChange={() =>
                                setReview({
                                  input,
                                  latest,
                                  pipelineName,
                                  choices: { ...choices, [label]: choice },
                                })
                              }
                              type="radio"
                            />
                            {choice === "latest" ? "Keep latest" : "Keep mine"}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ) : (
                    <details>
                      <summary className="cursor-pointer text-sm font-medium">
                        {label} · {outcomes[kind]}
                      </summary>
                      {comparison}
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="type-secondary text-foreground">
            Your edits already match the latest definition.
          </p>
        )
      ) : (
        <p className="type-secondary text-foreground">
          Correct your source in the editor before reviewing it. {plan?.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          className="ui-button-primary"
          disabled={busy || !ready}
          onClick={() => {
            if (!latest || !plan?.ok) return;
            const source = resolveDraftReview(latest, plan, choices);
            if (source) onApply(source);
          }}
          type="button"
        >
          Apply choices to editor
        </Button>
        <Button className="ui-button" disabled={busy} onClick={onDiscard} type="button">
          Discard my edits
        </Button>
      </div>
    </section>
  );
}
