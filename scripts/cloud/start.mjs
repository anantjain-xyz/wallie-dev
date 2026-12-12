import { spawn } from "node:child_process";
import { once } from "node:events";

// Own separate Linux process groups so pnpm's children also receive shutdown.
const children = [["worker"], ["dev", "--webpack", "-p", "3000"]].map((args) =>
  spawn("pnpm", args, { stdio: "inherit", detached: true }),
);
const exits = children.map((child) => once(child, "exit"));
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}
process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));
try {
  const [code] = await Promise.race(exits);
  stop(code || 1);
} finally {
  stop(1);
  await Promise.allSettled(exits);
}
