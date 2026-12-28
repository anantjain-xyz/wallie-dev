import { spawn } from "node:child_process";

/**
 * No shell, inherited output, or raw credential-provider errors. With `raw` the
 * result is the exact stdout bytes instead of trimmed text.
 */
export function runCommand(command, args, options = {}) {
  return new Promise((done, reject) => {
    if (options.signal?.aborted) return reject(new Error("Command interrupted"));
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: options.processGroup === true,
    });
    const stdout = [];
    let outputBytes = 0;
    let stderr = "";
    let failure;
    let killTimer;
    const stop = (signal) => {
      if (options.processGroup === true && child.pid) {
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          // Preserve the original failure when a second kill races process teardown.
          if (error.code !== "ESRCH") failure ??= "process-group termination failed";
        }
      } else child.kill(signal);
    };
    const kill = (reason) => {
      failure = reason;
      stop("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => kill("timeout"), options.timeout ?? 120_000);
    const abort = () => {
      failure = "interrupted";
      stop("SIGTERM");
      killTimer = setTimeout(() => kill("interrupted"), 5_000);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk) => {
      stdout.push(chunk);
      outputBytes += chunk.length;
      if (outputBytes + stderr.length > 32 * 1024 * 1024) kill("output limit");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (outputBytes + stderr.length > 32 * 1024 * 1024) kill("output limit");
    });
    child.on("error", (error) => {
      failure = error.code ?? "process error";
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", abort);
      // A plugin may outlive Notation even after its stdio closes. End the entire
      // private process group before discarding credentialed runtime files.
      if (options.processGroup === true) stop("SIGKILL");
      if (code === 0 && !failure) {
        const bytes = Buffer.concat(stdout);
        return done(options.raw ? bytes : bytes.toString("utf8").trim());
      }
      const awsCode = stderr.match(/\(([\w.-]+)\) when calling/)?.[1];
      reject(
        Object.assign(
          new Error(`${command} ${args[0]} failed (${awsCode ?? failure ?? `exit ${code}`})`),
          {
            awsCode,
          },
        ),
      );
    });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}

export const requireThat = (condition, message) => {
  if (!condition) throw new Error(message);
};

export const parseJson = (output) => {
  try {
    return JSON.parse(output.toString("utf8"));
  } catch {
    throw new Error("Command returned invalid JSON");
  }
};
