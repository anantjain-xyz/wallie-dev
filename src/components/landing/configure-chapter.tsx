import { AgentProviderLogo } from "@/components/shared/agent-provider-options";
import { SandboxProviderLogo } from "@/components/shared/sandbox-provider-logos";
import { GlassFill } from "@/components/ui/glass";
import type { AgentProvider, SandboxProvider } from "@/lib/sandbox/types";

import styles from "./landing.module.css";
import { scenario } from "./scenario";

const agentProviders = {
  "Claude Code": "claude-code",
  Codex: "codex",
  Cursor: "cursor",
  OpenCode: "opencode",
  Pi: "pi",
} as const satisfies Record<(typeof scenario.agents)[number], AgentProvider>;

const sandboxProviders = {
  E2B: "e2b",
  Daytona: "daytona",
  Vercel: "vercel",
} as const satisfies Record<(typeof scenario.sandboxes)[number], SandboxProvider>;

const steps = [
  { title: "Connect a repo", body: "Point Wallie at the GitHub repo your agents will change." },
  { title: "Add stages", body: "Name each stage and give it a prompt." },
  { title: "Pick reviewers", body: "Choose who approves each stage before the next one starts." },
] as const;

const stageIcons = {
  Plan: "M3.5 18.5h23v-3h-23zM8.5 15.5v-12h12v12m-9-8h6m-6 3h6M6.5 18.5v3m17-3v3M22 13l4-4 1.5 1.5-4 4",
  Build: "M2.5 19.5h26m-22 0v-15h18v15m-21-15h24m-12 0v7m-4 0h8m-7 2h6m-8 3h10",
} as const satisfies Record<(typeof scenario.stages)[number]["name"], string>;

// The numbered pins tie each step to the part of the drawing it sets.
function StepPin({ step }: { step: number }) {
  return (
    <span className={`${styles.stepPin} ${styles.technical}`} aria-hidden="true">
      {step}
    </span>
  );
}

export function ConfigureChapter() {
  return (
    <section
      className={styles.chapter}
      id="configure"
      aria-labelledby="configure-title"
      tabIndex={-1}
    >
      <div className={`${styles.chapterIndex} ${styles.technical}`} id="studio" tabIndex={-1}>
        <span className={styles.indexPin} aria-hidden="true">
          01
        </span>{" "}
        Configure
      </div>
      <div className={styles.configureLayout}>
        <div className={styles.chapterCopy}>
          <h2 id="configure-title">Configure your factory.</h2>
          <p>Set it up once. Wallie follows it for every task.</p>
          <ol className={styles.configureSteps}>
            {steps.map((step, index) => (
              <li key={step.title}>
                <StepPin step={index + 1} />
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <figure className={styles.exampleFigure} aria-labelledby="example-factory-name">
          <div className={styles.exampleMat}>
            <div className={styles.exampleCard}>
              <GlassFill material="clear" surface="frosted" swell={false} />
              <div className={styles.cardHead}>
                <p className={styles.technical}>Factory</p>
                <h3 id="example-factory-name">{scenario.factory.name}</h3>
                <p className={styles.cardRepo}>
                  <StepPin step={1} />
                  <span className={styles.technical}>Repo</span>{" "}
                  <code>{scenario.factory.repo}</code>
                </p>
              </div>
              <ol className={styles.cardStages} role="list" aria-label="Stages">
                {scenario.stages.map((stage, index) => (
                  <li key={stage.name}>
                    <p className={styles.cardStageName}>
                      {index === 0 ? <StepPin step={2} /> : null}
                      <b>{stage.name}</b>
                      <svg viewBox="0 0 31 23" aria-hidden="true">
                        <path d={stageIcons[stage.name]} />
                      </svg>
                    </p>
                    <p className={styles.cardPrompt}>{stage.prompt}</p>
                    <p className={styles.cardReviewer}>
                      {index === 0 ? <StepPin step={3} /> : null}
                      <span className={styles.technical}>Reviewer</span> {stage.reviewer}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <figcaption className={`${styles.technical} ${styles.figureLegend}`}>
            <span>Fig. B — Example factory</span>
          </figcaption>
        </figure>
      </div>
      <div className={styles.byo}>
        <div className={styles.byoRow}>
          <p className={styles.technical} id="byo-agent">
            Bring your own agent
          </p>
          <ul aria-labelledby="byo-agent">
            {scenario.agents.map((agent) => (
              <li key={agent}>
                <AgentProviderLogo monochrome provider={agentProviders[agent]} />
                {agent}
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.byoRow}>
          <p className={styles.technical} id="byo-sandbox">
            Bring your own sandbox
          </p>
          <ul aria-labelledby="byo-sandbox">
            {scenario.sandboxes.map((sandbox) => (
              <li key={sandbox}>
                <SandboxProviderLogo provider={sandboxProviders[sandbox]} />
                {sandbox}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
