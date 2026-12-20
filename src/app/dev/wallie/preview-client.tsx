"use client";

import { useState } from "react";
import { Wallie, type WallieMood } from "@/components/shared/wallie";
import { WALLIE_MOODS } from "@/components/shared/wallie-looks";

const LABELS: Record<WallieMood, string> = {
  idle: "Idle: nothing running",
  hello: "Hello: you just arrived",
  thinking: "Thinking: writing the plan",
  working: "Working: building in the sandbox",
  review: "Needs you: ready for review",
  happy: "Approved: stage approved",
  concerned: "Concerned: run failed",
  sleeping: "Sleeping: all quiet",
};

export function WalliePreview() {
  const [mood, setMood] = useState<WallieMood>("idle");
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 p-6">
      <h1 className="text-2xl font-semibold">Wallie</h1>
      <section className="flex flex-col items-center gap-4 rounded-content border border-border bg-canvas p-8">
        <Wallie mood={mood} className="h-auto w-72 text-accent" />
        <p className="text-sm text-muted" aria-live="polite">
          {LABELS[mood]}
        </p>
        <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Mood">
          {WALLIE_MOODS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === mood}
              className="min-h-11 rounded-content border border-border px-3 text-sm aria-pressed:border-accent aria-pressed:bg-accent-soft"
              onClick={() => setMood(option)}
            >
              {LABELS[option].split(":")[0]}
            </button>
          ))}
        </div>
      </section>
      <section aria-labelledby="wallie-sizes" className="flex flex-col gap-4">
        <h2 id="wallie-sizes" className="text-base font-semibold">
          Every mood at app sizes
        </h2>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {WALLIE_MOODS.map((option) => (
            <li
              key={option}
              className="flex flex-col items-center gap-2 rounded-content border border-border p-4"
            >
              <div className="flex items-end gap-3 text-accent">
                <Wallie mood={option} className="h-9 w-10" />
                <Wallie mood={option} className="h-auto w-24" />
              </div>
              <span className="text-sm text-muted">{LABELS[option].split(":")[0]}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
