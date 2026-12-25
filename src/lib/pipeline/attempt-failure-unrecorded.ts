/**
 * A stage failed in a way its retry limit may allow again, but the database did
 * not record it. The attempt still owns its job: the worker leaves it for stall
 * recovery, which applies the retry limit, instead of ending the job.
 */
export class AttemptFailureUnrecordedError extends Error {
  constructor(failure: string, cause: unknown) {
    super(`Stage failure could not be recorded: ${failure}`, { cause });
    this.name = "AttemptFailureUnrecordedError";
  }
}
