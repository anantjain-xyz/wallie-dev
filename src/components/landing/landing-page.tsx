import Link from "next/link";

import { GitHubIcon } from "@/components/shared/icons/github-icon";
import { Wallie } from "@/components/shared/wallie";
import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { signupPath } from "@/lib/routes";

import { ConfigureChapter } from "./configure-chapter";
import { ImproveChapter } from "./improve-chapter";
import styles from "./landing.module.css";
import { scenario } from "./scenario";
import { SessionTour } from "./session-tour";

export const factoryTourHeading = "Self-improving software factory";

const repoUrl = "https://github.com/anantjain-xyz/wallie-dev";
const docsUrl = `${repoUrl}#readme`;
const selfHostingUrl =
  "https://github.com/anantjain-xyz/wallie-dev/blob/main/docs/deployment/self-hosting.md";
const licenseUrl = "https://github.com/anantjain-xyz/wallie-dev/blob/main/LICENSE";

function TourBrand() {
  return (
    <a className={styles.brand} href="#top" aria-label="Wallie, back to top">
      <Wallie mood="hello" />
      <span>Wallie</span>
    </a>
  );
}

export function LandingPage() {
  return (
    <div className={styles.page}>
      {/* The header keeps its place in the page, so #top works; only the pill inside floats. */}
      <header className={styles.mastFrame} id="top" tabIndex={-1} aria-label="Wallie">
        <div className={`${styles.mast} ${styles.shell}`}>
          <TourBrand />
          <nav className={styles.mastNav} aria-label="Tour chapters">
            <a href="#configure">
              <span aria-hidden="true">01</span> Configure
            </a>
            <a href="#run">
              <span aria-hidden="true">02</span> Run
            </a>
            <a href="#improve">
              <span aria-hidden="true">03</span> Improve
            </a>
          </nav>
          <div className={styles.mastActions}>
            <a
              href={repoUrl}
              className={`${styles.quiet} ${styles.mastIcon}`}
              aria-label="Wallie on GitHub"
            >
              <GitHubIcon />
            </a>
            <Link href="/login" prefetch={false} className={styles.quiet}>
              Sign in
            </Link>
            <ButtonLink
              href={signupPath()}
              prefetch={false}
              className={`ui-button-primary ${styles.button} ${styles.mastAction}`}
            >
              Sign up
            </ButtonLink>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} aria-labelledby="hero-title">
        <section className={`${styles.hero} ${styles.shell}`} aria-labelledby="hero-title">
          <div className={styles.heroGrid}>
            <div>
              <h1 id="hero-title">{factoryTourHeading}</h1>
              <p className={styles.heroDeck}>
                Set up a factory for your coding agents. Review their work, then use recurring
                failures to improve future sessions.
              </p>
              <ButtonAnchor className={`ui-button-primary ${styles.button}`} href="#configure">
                Start the tour{" "}
                <span className={styles.arrow} aria-hidden="true">
                  ↓
                </span>
              </ButtonAnchor>
            </div>
            <figure className={styles.heroFigure}>
              <svg
                className={styles.factoryArt}
                viewBox="0 0 720 440"
                role="img"
                aria-labelledby="factory-title"
                aria-describedby="factory-desc"
              >
                <title id="factory-title">Cutaway drawing of the Wallie software factory</title>
                <desc id="factory-desc">
                  A terminal and drafting bench feed a roller conveyor. It carries the highlighted
                  issue through an inspection gantry toward a dispatch crate. A marked return path
                  leads back to the studio.
                </desc>
                <use href="/factory-tour-cutaway.svg#factory-cutaway" />
              </svg>
              <figcaption className={`${styles.technical} ${styles.figureLegend}`}>
                <span>Fig. A — Factory cutaway</span>
                <span>Illustration / not to scale</span>
              </figcaption>
            </figure>
          </div>
        </section>

        <div className={`${styles.tour} ${styles.shell}`}>
          <ConfigureChapter />

          <section className={styles.chapter} id="run" aria-labelledby="run-title" tabIndex={-1}>
            <div className={`${styles.chapterIndex} ${styles.technical}`} id="line" tabIndex={-1}>
              <span className={styles.indexPin} aria-hidden="true">
                02
              </span>{" "}
              Run
            </div>
            <div className={styles.chapterLead}>
              <h2 id="run-title">Follow a session through review.</h2>
              <p>
                Start from a task or a Linear issue. Wallie runs each stage in a sandbox and waits
                for your review.
              </p>
            </div>
            <section className={styles.lineDeck} aria-labelledby="issue-title">
              <div className={styles.deckHead}>
                <p className={`${styles.technical} ${styles.deckLabel}`}>
                  <span className={styles.ticketIcon} aria-hidden="true" /> {scenario.issue.id}
                </p>
                <h3 id="issue-title">{scenario.issue.title}</h3>
              </div>
              <SessionTour />
            </section>
          </section>

          <ImproveChapter />
        </div>

        <section
          className={`${styles.start} ${styles.shell}`}
          id="start"
          aria-labelledby="start-title"
          tabIndex={-1}
        >
          <div className={styles.startMain}>
            <div className={styles.startCopy}>
              <p className={`${styles.technical} ${styles.muted}`}>End of the tour</p>
              <h2 id="start-title">Make your own software factory</h2>
              <p>Use the hosted version, or self-host it.</p>
            </div>
            <div className={styles.startOptions}>
              <div className={styles.startOption}>
                <p className={styles.technical}>Hosted</p>
                <h3>Use wallie.dev</h3>
                <p id="hosted-setup">
                  Sign up with your email, then connect your GitHub repository, sandbox and coding
                  agent.
                </p>
                <div className={styles.startActions}>
                  <ButtonLink
                    href={signupPath()}
                    prefetch={false}
                    className={`ui-button-primary ${styles.button}`}
                    aria-describedby="hosted-setup"
                  >
                    Sign up
                  </ButtonLink>
                  <ButtonLink
                    href="/login"
                    prefetch={false}
                    className={`ui-button ${styles.button}`}
                  >
                    Sign in
                  </ButtonLink>
                </div>
              </div>
              <div className={styles.startOption}>
                <p className={styles.technical}>Self-hosted</p>
                <h3>Run it yourself</h3>
                <p id="self-hosted-setup">Deploy Wallie on your own Vercel and Supabase.</p>
                <div className={styles.startActions}>
                  <ButtonAnchor
                    href={selfHostingUrl}
                    className={`ui-button ${styles.button}`}
                    aria-describedby="self-hosted-setup"
                  >
                    Read the self-hosting guide{" "}
                    <span className={styles.arrow} aria-hidden="true">
                      ↗
                    </span>
                  </ButtonAnchor>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className={`${styles.footer} ${styles.shell}`} aria-label="Page footer">
        <TourBrand />
        <div className={styles.footerLinks}>
          <Link href="/docs" prefetch={false}>
            API docs
          </Link>
          <a href={docsUrl}>Docs &amp; source</a>
          <a href={licenseUrl}>MIT License</a>
        </div>
        <a href="#top" className={styles.topLink}>
          Back to top <span aria-hidden="true">↑</span>
        </a>
      </footer>
    </div>
  );
}
