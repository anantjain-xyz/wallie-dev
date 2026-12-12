import styles from "./landing.module.css";
import { scenario } from "./scenario";

const { improve } = scenario;
const buildPrompt = scenario.stages[1].prompt;

export function ImproveChapter() {
  return (
    <section
      className={`${styles.chapter} ${styles.improve}`}
      id="improve"
      aria-labelledby="improve-title"
      tabIndex={-1}
    >
      <div className={`${styles.chapterIndex} ${styles.technical}`}>
        <span className={styles.indexPin} aria-hidden="true">
          03
        </span>{" "}
        Improve
      </div>
      <div className={styles.chapterLead}>
        <h2 id="improve-title">Every run should improve your factory.</h2>
        <p>
          Find a failure that keeps coming back, fix the prompt once, and every new run starts from
          the fix.
        </p>
      </div>

      <div className={styles.benchLayout}>
        <section className={styles.benchModule} aria-labelledby="improve-find-title">
          <p className={`${styles.technical} ${styles.muted}`}>01 / Find</p>
          <h3 id="improve-find-title">Find what keeps failing.</h3>
          <p>Wallie groups runs that fail the same check.</p>
          <div className={styles.evidencePlate} role="group" aria-label="Runs that fail one check">
            <p className={`${styles.plateCap} ${styles.technical}`}>
              <span>Failing check: {improve.failure}</span>
              <span>{improve.failingIssues.length} runs</span>
            </p>
            <ul className={styles.sourceList} role="list">
              {improve.failingIssues.map((issue) => (
                <li key={issue}>
                  <b>{issue}</b>
                  <span>Build</span>
                  <strong>Check failed</strong>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className={styles.benchModule} aria-labelledby="improve-change-title">
          <p className={`${styles.technical} ${styles.muted}`}>02 / Change</p>
          <h3 id="improve-change-title">Change one instruction.</h3>
          <p>Add the missing step to the Build prompt.</p>
          <figure className={styles.evidencePlate}>
            <figcaption className={`${styles.plateCap} ${styles.technical}`}>
              <span>Build prompt</span>
            </figcaption>
            <dl className={styles.patch}>
              <div>
                <dt>Current</dt>
                <dd>{buildPrompt}</dd>
              </div>
              <div className={styles.accent}>
                <dt>Proposed</dt>
                <dd>
                  <span aria-hidden="true">+</span> {improve.promptAddition}
                </dd>
              </div>
            </dl>
          </figure>
        </section>

        <section className={styles.benchModule} aria-labelledby="improve-test-title">
          <p className={`${styles.technical} ${styles.muted}`}>03 / Test</p>
          <h3 id="improve-test-title">Test the fix.</h3>
          <p>Run the same benchmark tasks on both prompts.</p>
          <figure className={styles.evidencePlate}>
            <figcaption className={`${styles.plateCap} ${styles.technical}`}>
              <span>Benchmark</span>
            </figcaption>
            <table className={styles.gateTable} aria-label="Benchmark">
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Current</th>
                  <th scope="col">Proposed</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">
                    <span className={styles.technical}>Fixed task</span> {improve.benchmark.fixed}
                  </th>
                  <td>Fails</td>
                  <td className={styles.accent}>Passes</td>
                </tr>
                <tr>
                  <th scope="row">
                    <span className={styles.technical}>Regression check</span>{" "}
                    {improve.benchmark.regression}
                  </th>
                  <td>Passes</td>
                  <td>Passes</td>
                </tr>
              </tbody>
            </table>
          </figure>
        </section>

        <section className={styles.benchModule} aria-labelledby="improve-adopt-title">
          <p className={`${styles.technical} ${styles.muted}`}>04 / Adopt</p>
          <h3 id="improve-adopt-title">Adopt it for new work.</h3>
          <p>Once you adopt it, new runs use the new prompt.</p>
          <figure className={styles.evidencePlate}>
            <figcaption className={`${styles.plateCap} ${styles.technical}`}>
              <span>Build prompt</span>
              <span>Adopted</span>
            </figcaption>
            <table className={styles.gateTable} aria-label="Adopted Build prompt">
              <thead>
                <tr>
                  <th scope="col">Issue</th>
                  <th scope="col">Prompt</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">
                    <span className={styles.technical}>Already running</span> {improve.runningIssue}
                  </th>
                  <td>Current</td>
                </tr>
                <tr>
                  <th scope="row">
                    <span className={styles.technical}>Next run</span> {improve.nextIssue}
                  </th>
                  <td className={styles.accent}>New</td>
                </tr>
              </tbody>
            </table>
          </figure>
        </section>
      </div>
    </section>
  );
}
