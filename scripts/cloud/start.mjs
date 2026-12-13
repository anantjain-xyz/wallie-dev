import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";

if (process.argv.includes("--native")) {
  const local = existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")) : {};
  const app = parseEnv(readFileSync(".wallie/native/app.env", "utf8"));
  app.WALLIE_DEPLOY_ENV = "development";
  if (
    app.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54521" ||
    app.WALLIE_SANDBOX_IMPL !== "fake"
  ) {
    throw Error("Expected the local native Supabase configuration.");
  }
  for (const [key, value] of Object.entries(app)) {
    if (
      [process.env[key], local[key]].some((current) => current !== undefined && current !== value)
    ) {
      throw Error("Conflicting " + key + " in environment or .env.local. No files changed.");
    }
    process.env[key] = value;
  }
}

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
  // pnpm can exit before its worker finishes deregistering from Postgres.
  // Keep the native backend alive while the worker process group drains.
  if (process.argv.includes("--native")) {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        process.kill(-children[0].pid, 0);
      } catch (error) {
        if (error.code === "ESRCH") break;
        throw error;
      }
      await delay(100);
    }
  }
}
