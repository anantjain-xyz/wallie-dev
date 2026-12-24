"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";

import { Button } from "@/components/ui/button";

import styles from "./landing.module.css";
import { scenario } from "./scenario";

const stations = [
  {
    name: "Intake",
    art: (
      <>
        <path d="M5 26h60v16H5zM5 31h17l6 5h14l6-5h17" />
        <path d="M22 26V6h32v20M29 12h18m-18 6h14M12 45h46" />
      </>
    ),
  },
  {
    name: "Plan",
    art: (
      <path d="M8 32h54m-48 0v12m42-12v12M14 26h42v6H14zM22 26V7h25v19m-20-14h15m-15 5h11m-6 9v-4h10v4M51 26l8-8 3 2-6 6" />
    ),
  },
  {
    name: "Build",
    art: (
      <path d="M12 44V12h8m38 32V12h-8M9 8h52v7H9zm15 7v11h22V15m-11 11v6m-5 0h10m-18 5h26m-30 7h34M48 8V4h7v4M20 22v17m30-17v17" />
    ),
  },
  {
    name: "Dispatch",
    art: (
      <>
        <path d="m9 15 13-9h39v31l-13 8H9zm0 0h39v30m0-30 13-9M22 6v9m31-4h-7m10-2h-7m-25 15v13m0-6c6 0 10-2 10-7" />
        <circle cx="24" cy="23" r="1.6" />
        <circle cx="24" cy="38" r="1.6" />
        <circle cx="34" cy="23" r="1.6" />
      </>
    ),
  },
] as const;

type Station = (typeof stations)[number]["name"];
type BuildReview = "initial" | "revised" | "approved";

const { issue } = scenario;

const buildVersions = {
  1: {
    title: "It exports every invoice.",
    description: "The tests pass, but the file ignores the filters on the page.",
    code: ["rows = invoices.all()", "download(csv(rows))"],
  },
  2: {
    title: "Now it exports what you see.",
    description: "Build reran with your feedback. A new test checks the filtered export.",
    code: ["rows = invoices.where(filters)", "download(csv(rows))"],
  },
} as const;

type StationAction = {
  label: string;
  arrow: string;
  onClick: () => void;
  ghost?: boolean;
};

// Every station's right column has the same shape: an eyebrow, one sentence
// and one button.
function StationSide({
  label,
  text,
  action,
  actionRef,
}: {
  label: string;
  text: string;
  action: StationAction;
  actionRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <div className={styles.panelSide}>
      <p className={styles.technical}>{label}</p>
      <p>{text}</p>
      <Button
        type="button"
        ref={actionRef}
        className={`${action.ghost ? "ui-button" : "ui-button-primary"} ${styles.button}`}
        onClick={action.onClick}
      >
        {action.label}{" "}
        <span className={styles.arrow} aria-hidden="true">
          {action.arrow}
        </span>
      </Button>
    </div>
  );
}

export function SessionTour() {
  const [station, setStation] = useState<Station>("Intake");
  const [planApproved, setPlanApproved] = useState(false);
  const [review, setReview] = useState<BuildReview>("initial");
  const [announcement, setAnnouncement] = useState("");
  const stationButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const headings = useRef<Partial<Record<Station, HTMLHeadingElement | null>>>({});
  const dispatchButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<Station | "dispatch" | null>(null);
  const stationIndex = stations.findIndex(({ name }) => name === station);
  const version = review === "initial" ? 1 : 2;
  const build = buildVersions[version];

  useEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target) {
      (target === "dispatch" ? dispatchButton.current : headings.current[target])?.focus();
    }
  }, [station, review]);

  function selectStation(
    next: Station,
    { focusHeading = false, message = `${issue.id} at ${next}.` } = {},
  ) {
    if (focusHeading) pendingFocus.current = next;
    setStation(next);
    setAnnouncement(message);
  }

  function handleStationKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = (index + stations.length - 1) % stations.length;
        break;
      case "ArrowRight":
        next = (index + 1) % stations.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = stations.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    selectStation(stations[next].name);
    stationButtons.current[next]?.focus();
  }

  function headingRef(name: Station) {
    return (heading: HTMLHeadingElement | null) => {
      headings.current[name] = heading;
    };
  }

  return (
    <>
      <div className={styles.stationFloor}>
        <div className={styles.stations} role="group" aria-label="Session stations">
          <span
            className={styles.stationThumb}
            style={{ transform: `translateX(${stationIndex * 100}%)` }}
            aria-hidden="true"
          />
          {stations.map(({ name, art }, index) => (
            <button
              key={name}
              type="button"
              className={styles.station}
              aria-pressed={station === name}
              aria-controls={`station-${name.toLowerCase()}`}
              ref={(button) => {
                stationButtons.current[index] = button;
              }}
              onClick={() => selectStation(name)}
              onKeyDown={(event) => handleStationKey(event, index)}
            >
              <svg viewBox="0 0 70 49" aria-hidden="true">
                {art}
              </svg>
              <span>
                <small aria-hidden="true">0{index + 1}</small> {name}
              </span>
            </button>
          ))}
        </div>
        <div className={styles.conveyor} aria-hidden="true">
          <svg viewBox="0 0 1120 32" preserveAspectRatio="none">
            <defs>
              <pattern id="tour-rollers" width="16" height="32" patternUnits="userSpaceOnUse">
                <path d="M8 7v18" stroke="var(--art-roller)" />
              </pattern>
            </defs>
            <rect x="0" y="5" width="1120" height="22" fill="var(--mist)" />
            <rect x="0" y="5" width="1120" height="22" fill="url(#tour-rollers)" />
            <path d="M0 5h1120M0 27h1120" stroke="var(--art-guide)" strokeWidth="1" />
          </svg>
          <div
            className={styles.carrierRow}
            style={{ transform: `translateX(${stationIndex * 100}%)` }}
          >
            <span className={`${styles.technical} ${styles.carrier}`}>{issue.id}</span>
          </div>
        </div>
      </div>

      <div className={styles.stationPanel} id="station-intake" hidden={station !== "Intake"}>
        <div className={styles.panelMain}>
          <p className={`${styles.technical} ${styles.artifactId}`}>Linear issue / {issue.id}</p>
          <h4 tabIndex={-1} ref={headingRef("Intake")}>
            An issue becomes a session.
          </h4>
          <p className={styles.taskCopy}>{issue.summary}</p>
        </div>
        <StationSide
          label="Next: Plan"
          text="The agent writes a plan before it touches code."
          action={{
            label: "Open Plan",
            arrow: "→",
            onClick: () => selectStation("Plan", { focusHeading: true }),
          }}
        />
      </div>

      <div className={styles.stationPanel} id="station-plan" hidden={station !== "Plan"}>
        <div className={styles.panelMain}>
          <p className={`${styles.technical} ${styles.artifactId}`}>
            <code>plan.md</code> / v1
          </p>
          <h4 tabIndex={-1} ref={headingRef("Plan")}>
            A plan for the export.
          </h4>
          <ol className={styles.artifactList}>
            <li>Add an “Export CSV” button to the invoices page.</li>
            <li>Build the file with date, customer and amount.</li>
            <li>Add a test for the file’s columns.</li>
          </ol>
        </div>
        <StationSide
          label="Your review"
          text={
            planApproved
              ? "Plan approved. Build uses it as input."
              : "Approve the plan to start Build."
          }
          action={{
            label: planApproved ? "Back to Build" : "Approve plan",
            arrow: "→",
            onClick: () => {
              setPlanApproved(true);
              selectStation("Build", {
                focusHeading: true,
                message: planApproved ? undefined : `Plan approved. ${issue.id} is at Build.`,
              });
            },
          }}
        />
      </div>

      <div className={styles.stationPanel} id="station-build" hidden={station !== "Build"}>
        {!planApproved ? (
          <>
            <div className={styles.panelMain}>
              <p className={`${styles.technical} ${styles.artifactId}`}>Build / Waiting for Plan</p>
              <h4 tabIndex={-1} ref={headingRef("Build")}>
                Build starts after the plan is approved.
              </h4>
            </div>
            <StationSide
              label="Waiting on: Plan"
              text="Approve the plan first."
              action={{
                label: "Go to Plan",
                arrow: "←",
                ghost: true,
                onClick: () => selectStation("Plan", { focusHeading: true }),
              }}
            />
          </>
        ) : (
          <>
            <div className={styles.panelMain}>
              <p className={`${styles.technical} ${styles.artifactId}`}>
                <code>build-report.md</code> / v{version}
              </p>
              <h4 tabIndex={-1} ref={headingRef("Build")}>
                {build.title}
              </h4>
              <p>{build.description}</p>
              <div className={styles.codeDocket}>
                <div className={styles.technical}>
                  <span>Code</span>
                  <span>Build v{version}</span>
                </div>
                <pre>
                  <code>
                    <span className={version === 2 ? styles.newLine : undefined}>
                      {build.code[0]}
                    </span>
                    {"\n"}
                    <span>{build.code[1]}</span>
                  </code>
                </pre>
              </div>
            </div>
            {review === "initial" && (
              <StationSide
                label="Your feedback"
                text={issue.feedback}
                action={{
                  label: "Request changes",
                  arrow: "↻",
                  onClick: () => {
                    pendingFocus.current = "Build";
                    setReview("revised");
                    setAnnouncement(
                      "Build reran with your feedback. Version 2 is ready for review.",
                    );
                  },
                }}
              />
            )}
            {review === "revised" && (
              <StationSide
                label="Your review"
                text="Version 2 is ready."
                action={{
                  label: "Approve Build v2",
                  arrow: "✓",
                  onClick: () => {
                    pendingFocus.current = "dispatch";
                    setReview("approved");
                    setAnnouncement("Build v2 approved.");
                  },
                }}
              />
            )}
            {review === "approved" && (
              <StationSide
                label="Approved"
                text="Build v2 is approved."
                actionRef={dispatchButton}
                action={{
                  label: "Open Dispatch",
                  arrow: "→",
                  onClick: () => selectStation("Dispatch", { focusHeading: true }),
                }}
              />
            )}
          </>
        )}
      </div>

      <div className={styles.stationPanel} id="station-dispatch" hidden={station !== "Dispatch"}>
        <div className={styles.panelMain}>
          <p className={`${styles.technical} ${styles.artifactId}`}>Dispatch / GitHub</p>
          <h4 tabIndex={-1} ref={headingRef("Dispatch")}>
            The change lands in a pull request.
          </h4>
          <p>
            Wallie opens a pull request on your repo and merges it when you approve the last stage.
          </p>
        </div>
        <StationSide
          label="Done"
          text="Every version and review stays in the session’s history."
          action={{
            label: "Start over",
            arrow: "↺",
            ghost: true,
            onClick: () => {
              setPlanApproved(false);
              setReview("initial");
              selectStation("Intake", { focusHeading: true });
            },
          }}
        />
      </div>
      <p className="sr-only" role="status" aria-atomic="true">
        {announcement}
      </p>
    </>
  );
}
