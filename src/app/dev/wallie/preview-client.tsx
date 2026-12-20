"use client";

import { useState } from "react";
import { Wallie, type WallieMood } from "@/components/shared/wallie";
import {
  flashWallie,
  pokeWallie,
  WALLIE_POKE_HOST,
  wallieLookAt,
} from "@/components/shared/wallie-attention";
import { WallieAvatar, WallieBot } from "@/components/shared/wallie-avatar";
import {
  WALLIE_COLOR_VALUES,
  WALLIE_COLORS,
  WALLIE_LOOKS,
  WALLIE_MOODS,
  type WallieColor,
  type WallieLook,
} from "@/components/shared/wallie-looks";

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

const SIZES = [24, 32, 40, 48] as const;
const SAMPLE_COLORS: WallieColor[] = ["indigo", "orange", "teal", "pink"];

const NAMES = [
  "Wallie",
  "Triage",
  "Release notes",
  "Flaky tests",
  "Docs",
  "Deps",
  "On call",
  "Billing",
  "Design review",
  "Migrations",
  "Changelog",
  "Support",
  "Perf",
  "Security",
  "Onboarding",
  "Metrics",
  "Search",
  "Mobile",
  "Infra",
  "Data",
];
const LIST_MOODS: WallieMood[] = ["idle", "working", "review", "idle", "thinking", "sleeping"];

const ROWS = NAMES.map((name, index) => ({
  id: `bot-${index}`,
  name,
  look: WALLIE_LOOKS[index % WALLIE_LOOKS.length]!,
  color: WALLIE_COLORS[index % WALLIE_COLORS.length]!,
  mood: index === 0 ? "idle" : LIST_MOODS[index % LIST_MOODS.length]!,
}));

const heading = "text-base font-semibold";
const card = "flex flex-col items-center gap-2 rounded-content border border-border p-4";
const label = "text-sm text-muted";
const button =
  "min-h-11 rounded-content border border-border px-3 text-sm aria-pressed:border-accent aria-pressed:bg-accent-soft";

export function WalliePreview() {
  const [mood, setMood] = useState<WallieMood>("idle");
  const [look, setLook] = useState<WallieLook>("classic");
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
              className={button}
              onClick={() => setMood(option)}
            >
              {LABELS[option].split(":")[0]}
            </button>
          ))}
        </div>
      </section>
      <section aria-labelledby="wallie-sizes" className="flex flex-col gap-4">
        <h2 id="wallie-sizes" className={heading}>
          Every mood at app sizes
        </h2>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {WALLIE_MOODS.map((option) => (
            <li key={option} className={card}>
              <div className="flex items-end gap-3 text-accent">
                <Wallie mood={option} className="h-9 w-10" />
                <Wallie mood={option} className="h-auto w-24" />
              </div>
              <span className={label}>{LABELS[option].split(":")[0]}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="wallie-looks" className="flex flex-col gap-4">
        <h2 id="wallie-looks" className={heading}>
          Looks
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {WALLIE_LOOKS.map((option, index) => (
            <li key={option} className={card} {...WALLIE_POKE_HOST}>
              <span style={{ color: WALLIE_COLOR_VALUES[WALLIE_COLORS[index]!] }}>
                <WallieBot
                  look={option}
                  motionKey={`look-body-${option}`}
                  className="h-auto w-28"
                />
              </span>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {SAMPLE_COLORS.map((color) => (
                  <WallieAvatar
                    key={color}
                    look={option}
                    color={color}
                    size={40}
                    motionKey={`look-${option}-${color}`}
                  />
                ))}
              </div>
              <span className={label}>{option}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="wallie-colors" className="flex flex-col gap-4">
        <h2 id="wallie-colors" className={heading}>
          Colours and sizes
        </h2>
        <div className="grid gap-3 rounded-content border border-border p-4">
          {WALLIE_COLORS.map((color) => (
            <div key={color} className="flex items-center gap-4" {...WALLIE_POKE_HOST}>
              <span className={`${label} w-14`}>{color}</span>
              {SIZES.map((size) => (
                <WallieAvatar
                  key={size}
                  look="classic"
                  color={color}
                  size={size}
                  motionKey={`size-${color}-${size}`}
                />
              ))}
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="wallie-avatar-moods" className="flex flex-col gap-4">
        <h2 id="wallie-avatar-moods" className={heading}>
          Avatar moods
        </h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Look">
          {WALLIE_LOOKS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === look}
              className={button}
              onClick={() => setLook(option)}
            >
              {option}
            </button>
          ))}
        </div>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {WALLIE_MOODS.map((option) => (
            <li key={option} className={card} {...WALLIE_POKE_HOST}>
              <WallieAvatar look={look} mood={option} size={48} motionKey={`mood-${option}`} />
              <span className={label}>{LABELS[option].split(":")[0]}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="wallie-list" className="grid gap-4 sm:grid-cols-[16rem_1fr]">
        <h2 id="wallie-list" className={`${heading} sm:col-span-2`}>
          Bot list
        </h2>
        <ul className="flex flex-col rounded-content border border-border py-1">
          {ROWS.map((row) => (
            <li key={row.id} {...WALLIE_POKE_HOST}>
              <button
                type="button"
                className="flex min-h-9 w-full items-center gap-2.5 px-3 text-start text-sm hover:bg-control-hover"
                onClick={() => flashWallie(row.id, "happy", 1500)}
              >
                <WallieAvatar
                  look={row.look}
                  color={row.color}
                  mood={row.mood}
                  size={28}
                  motionKey={`list-${row.id}`}
                  group={row.id}
                />
                <span className="truncate">{row.name}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Message
            <input
              className="min-h-11 rounded-content border border-border-control bg-sheet px-3"
              onInput={(event) => {
                const input = event.currentTarget;
                const box = input.getBoundingClientRect();
                const x = Math.min(box.right - 12, box.left + 12 + input.value.length * 7.5);
                wallieLookAt(x, box.top + box.height / 2);
              }}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => pokeWallie("bot-0")}>
              Poke Wallie
            </button>
            <button
              type="button"
              className={button}
              onClick={() => flashWallie("bot-0", "concerned", 2000)}
            >
              Flash concerned
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
